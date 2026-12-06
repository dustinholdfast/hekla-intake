/** A separate deployment of Katia. Leave Hekla's other routes and scheduled handler unreachable. */
import hekla from "./index.ts";

const HEKLA = "https://hekla-intake.dustin-eef.workers.dev";
const PATHS = new Set(["/katia", "/katia.js", "/katia.css", "/session.js", "/app.css",
  "/favicon.ico", "/katia-wordmark-dark.webp", "/hekla-icon-dark.png"]);

export default {
  fetch(request: Request, env: Env, ctx: ExecutionContext): Response | Promise<Response> {
    const url = new URL(request.url);
    const { pathname: path } = url;
    const view = request.method === "GET" || request.method === "HEAD";
    if (view && ["/", "/katia/", "/katia.html"].includes(path)) return Response.redirect(new URL("/katia", url).toString(), 302);
    if (view && path === "/inventory") return Response.redirect(HEKLA + "/inventory", 302);
    if (view && path === "/katia") {
      // Rewrite the shared page's link to Hekla only in this deployment.
      return Promise.resolve(hekla.fetch(request, env, ctx)).then(response => {
        if (!(response.headers.get("content-type") ?? "").includes("text/html")) return response;
        return new HTMLRewriter().on('a[href="/"]', { element(el) { el.setAttribute("href", HEKLA + "/"); } }).transform(response);
      });
    }
    const publicAsset = view && (PATHS.has(path) || /^\/fonts\/[\w.-]+\.woff2$/.test(path));
    const allowedApi = (request.method === "GET" && ["/api/config", "/api/session", "/api/katia/counts", "/api/katia/transfers"].includes(path)) ||
      (request.method === "POST" && (["/api/katia/preview", "/api/katia/details", "/api/katia/transfers"].includes(path) || /^\/api\/katia\/transfers\/[a-f0-9-]{36}\/return$/i.test(path))) ||
      (["PUT", "DELETE"].includes(request.method) && path === "/api/katia/counts");
    if (!publicAsset && !allowedApi) return new Response("Not found", { status: 404, headers: { "cache-control": "no-store" } });
    return hekla.fetch(request, env, ctx);
  },
};
