export async function POST(request: Request) {
  if (process.env.VERCEL_ENV === "production") return new Response(null, { status: 404 });
  const limit = 96_000;
  if (Number(request.headers.get("content-length")) > limit)
    return new Response(null, { status: 413 });
  const text = await request.text();
  if (text.length > limit) return new Response(null, { status: 413 });
  let input: unknown;
  try {
    input = JSON.parse(text);
  } catch {
    return Response.json({ error: "Planen behöver giltig JSON." }, { status: 400 });
  }
  const { CanvasInputError, inspectInit } = await import("@/app/demo/builder/canvas/inspect-init");
  try {
    return Response.json(await inspectInit(input), { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    if (error instanceof CanvasInputError)
      return Response.json({ error: error.message }, { status: 400 });
    throw error;
  }
}
