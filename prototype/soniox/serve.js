// Servidor estático mínimo para o protótipo (getUserMedia exige http://localhost).
// Uso: bun serve.js [porta]
const port = Number(process.argv[2]) || 8787;

Bun.serve({
  port,
  async fetch(request) {
    const url = new URL(request.url);
    let path = url.pathname === "/" ? "/index.html" : url.pathname;
    const file = Bun.file(new URL(`.${path}`, import.meta.url).pathname);
    const exists = await file.exists();
    if (!exists) return new Response("Not found", { status: 404 });
    return new Response(file);
  }
});

console.log(`Protótipo Soniox em http://localhost:${port}`);
