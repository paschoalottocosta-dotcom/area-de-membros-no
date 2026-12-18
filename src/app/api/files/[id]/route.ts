import { unstable_cache } from "next/cache";
import { NextResponse } from "next/server";

import { LESSON_FILES_BUCKET, storedFileName, storedFilePath } from "@/lib/lesson-files";
import { createAdminClient } from "@/lib/supabase/admin";
import { createClient } from "@/lib/supabase/server";

// O link assinado vale 24 horas e é reaproveitado por 12 horas: assim todo clique no mesmo material
// leva ao MESMO endereço, que o navegador e o CDN do Supabase conseguem guardar em cache, em vez de um
// endereço novo (e um download completo novo) a cada clique. Sobram sempre pelo menos 12 horas de validade.
const SIGNED_URL_SECONDS = 60 * 60 * 24;
const SIGNED_URL_REUSE_SECONDS = 60 * 60 * 12;

const getSignedDownloadUrl = unstable_cache(
  async (path: string, downloadName: string) => {
    const { data, error } = await createAdminClient().storage.from(LESSON_FILES_BUCKET).createSignedUrl(path, SIGNED_URL_SECONDS, { download: downloadName });
    // Erro sobe como exceção para não ficar guardado no cache.
    if (error || !data) throw new Error(error?.message ?? "Link não gerado.");
    return data.signedUrl;
  },
  ["lesson-file-signed-url"],
  { revalidate: SIGNED_URL_REUSE_SECONDS },
);

// Download de material da aula: a consulta usa a sessão do aluno, então as regras do banco (RLS)
// só devolvem o arquivo se ele tiver acesso ativo ao produto e não estiver banido.
// Essa checagem continua acontecendo a cada clique; só o link final do Storage é reaproveitado.
export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return NextResponse.redirect(new URL("/login", request.url));

  const { data: file } = await supabase.from("lesson_files").select("file_name, file_url").eq("id", id).maybeSingle();
  if (!file) return NextResponse.json({ error: "Arquivo não encontrado ou sem acesso." }, { status: 404 });

  const path = storedFilePath(file.file_url);
  if (!path) return NextResponse.redirect(file.file_url);

  const extension = storedFileName(file.file_url).match(/\.[a-z0-9]+$/)?.[0] ?? "";
  try {
    const signedUrl = await getSignedDownloadUrl(path, `${file.file_name}${extension}`);
    // O redirecionamento em si não fica em cache, para a checagem de acesso rodar sempre.
    const response = NextResponse.redirect(signedUrl);
    response.headers.set("Cache-Control", "private, no-store");
    return response;
  } catch {
    return NextResponse.json({ error: "Não foi possível gerar o download." }, { status: 500 });
  }
}
