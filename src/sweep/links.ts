import { pageKind } from "../agent/progress";

const FILE = /\.(pdf|csv|xlsx?|docx?|zip|png|jpe?g|svg|webp|gif|ico|mp4|mp3|xml|json|txt|ics|js|css)$/i;
/** An address that works once (a confirmation, an invite) is not for opening again. */
export const ONE_USE = /[?&#](token|code|key|otp|ticket|invite|signature)=|\/(confirm|verify|reset|invite|join|magic|callback|unsubscribe)\/[^/]{8,}/i;

/** As people type it in an address: no capitals or accents, so "Déconnexion" and /deconnexion are one word. */
const plain = (s: string) => s.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
const anyOf = (words: string) => words.split(",").map((w) => plain(w.trim())).join("|");

// What a link says, or its address, when opening it would end the session or change something, in
// the languages people use Debutly in. A page skipped by mistake is one page not measured; a link
// followed by mistake signs the check out, or deletes a customer's data.
const ACTS = new RegExp(
  `(?<!\\p{L})(${[
    "(log|sign)[ -]?(me |you )?(out|off)|end session|session end|disconnect|exit|switch",
    "delete|remove|destroy|discard|erase|purge|trash|cancel|unsubscribe|deactivate|disable|revoke|suspend|archive|unarchive",
    "approve|accept|reject|decline|publish|unpublish|impersonate|export|download|add(ed)? to (cart|bag|basket|wishlist|favou?rites)",
    anyOf("abmelden, ausloggen, löschen, loeschen, entfernen, stornieren, kündigen, archivieren, genehmigen, ablehnen, deaktivieren, herunterladen, in den warenkorb"),
    anyOf("déconnexion, déconnecter, supprimer, effacer, retirer, annuler, résilier, archiver, approuver, refuser, désactiver, télécharger, ajouter au panier"),
    anyOf("cerrar sesión, salir, eliminar, borrar, quitar, cancelar, archivar, aprobar, rechazar, desactivar, descargar, añadir al carrito"),
    anyOf("çıkış, oturumu kapat, sil, kaldır, iptal, arşivle, onayla, reddet, indir, sepete ekle, cikis"),
    anyOf("выйти, выход, удалить, отменить, архивировать, одобрить, отклонить, отключить, скачать, в корзину"),
  ].join("|")})(?!\\p{L})`,
  "u",
);
/** The same in scripts that join words to what stands before them, or don't space them. */
const ACTS_JOINED = new RegExp(
  [
    anyOf("خروج, حذف, إزالة, إلغاء, أرشفة, موافقة, رفض, تعطيل, تنزيل, إلى السلة, لغو, بایگانی, دانلود, لاگ آؤٹ, سائن آؤٹ, منسوخ"),
    anyOf("लॉग आउट, लॉगआउट, साइन आउट, हटाएं, मिटाएं, डिलीट, रद्द"),
    anyOf("退出, 登出, 注销, 删除, 移除, 取消, 归档, 批准, 拒绝, 停用, 下载, 加入购物车"),
  ].join("|"),
  "u",
);
/** What an address does to the record named beside it: /cart/add/12, /posts/9/like. On its own (/add, /start) it is a page. */
const VERB = /^(add|toggle|like|unlike|follow|unfollow|vote|upvote|downvote|star|unstar|pin|unpin|mark|complete|close|reopen|restore|duplicate|clone|copy|send|resend|pay|buy|join|leave|start|stop|pause|resume|activate|enable|confirm|assign|unassign|claim|save|block|ban|reset)(?![a-z])/;
const isRecord = (segment: string | undefined) => !!segment && !/^v\d+$/.test(segment) && (/\d/.test(segment) || pageKind(segment) !== segment);

const decoded = (path: string) => {
  try {
    return decodeURIComponent(path);
  } catch {
    return path;
  }
};

/** Whether opening an address only shows a page. Names: whatever the link to it says, or shows as an icon. */
export function onlyShows(href: string, ...names: (string | undefined)[]): boolean {
  const path = decoded(href.split(/[?#]/)[0]).replace(/([a-z])([A-Z])/g, "$1 $2");
  if (FILE.test(path) || ONE_USE.test(href)) return false;
  const said = plain([...names, path.replace(/[-_/.]+/g, " ")].filter(Boolean).join(" \n "));
  if (ACTS.test(said) || ACTS_JOINED.test(said)) return false;
  const segments = path.toLowerCase().split("/").filter(Boolean);
  return !segments.some((s, i) => VERB.test(s) && (isRecord(segments[i - 1]) || isRecord(segments[i + 1])));
}
