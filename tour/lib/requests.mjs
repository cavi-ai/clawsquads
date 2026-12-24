export const PLUGIN_ROUTE = "/plugins/clawsquads/";

// Directory checks on blur and status reads use a nonce-bearing JSON body. A start requires confirm:true.
export function isPanelRead(req) {
  if (req.method() !== "POST" || new URL(req.url()).pathname !== PLUGIN_ROUTE + "panel/action") return false;
  try {
    const body = JSON.parse(req.postData());
    return !body.async && (body.action === "inference-status" ||
      (body.action === "browse-dir" && typeof body.args?.path === "string" && body.args.path.length > 0) ||
      (body.action === "squad-up" && body.args?.confirm === false));
  } catch {
    return false;
  }
}
