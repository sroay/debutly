import { pageKind } from "../agent/progress";

const FILE = /\.(pdf|csv|xlsx?|docx?|zip|png|jpe?g|svg|webp|gif|ico|mp4|mp3|xml|json|txt|ics|js|css)$/i;
const TOKEN = /[?&#](token|code|key|otp|ticket|invite|signature)=/i;
const HANDED_OUT = /\/(confirm|verify|reset|invite|join|magic|callback|unsubscribe)\/([^/?#]{8,})/i;
/** An address that works once (a confirmation, an invite) is not for opening again. */
export const worksOnce = (href: string) => TOKEN.test(href) || HANDED_OUT.test(href);

/** As people type it in an address: no capitals or accents, so "Déconnexion" and /deconnexion are one word. */
const plain = (s: string) => s.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/ı/g, "i");
const anyOf = (words: string) => words.split(",").map((w) => plain(w.trim())).join("|");

const SIGN_OUT = `(log|sign)[ -]?(me |you )?(out|off)|${anyOf("abmelden, ausloggen, (se |me )?déconnecter, déconnexion, cerrar (la )?sesión, çıkış yap, oturumu kapat, выйти, تسجيل الخروج, لاگ آؤٹ, سائن آؤٹ, लॉग आउट, लॉगआउट, साइन आउट, 退出登录, 登出, 注销")}`;
const ONLY_SIGN_OUT = new RegExp(`^(${SIGN_OUT})$`, "u");
/** Whether a control says that it signs out, and nothing else. */
export const signsOut = (...names: (string | undefined)[]) => names.some((n) => n && ONLY_SIGN_OUT.test(plain(n.trim())));

// What a link says, or its address, when opening it would end the session or change something, in
// the languages people use Debutly in. English puts the verb first ("Delete account"; "How to
// delete" is a page), others put it anywhere, and some scripts join words or don't space them.
const ACTS = new RegExp(
  [
    `^(${[
      "end session|session end|disconnect|exit|switch|delete|remove|destroy|discard|erase|purge|trash|cancel|unsubscribe|deactivate|disable|revoke|suspend|archive|unarchive",
      "approve|accept|reject|decline|publish|unpublish|impersonate|export|download|add(ed)? to (cart|bag|basket|wishlist|favou?rites)",
    ].join("|")})(?!\\p{L})`,
    `(?<!\\p{L})(${[
      SIGN_OUT,
      anyOf("löschen, loeschen, entfernen, stornieren, kündigen, archivieren, genehmigen, ablehnen, deaktivieren, herunterladen, in den warenkorb"),
      anyOf("supprimer, effacer, retirer, annuler, résilier, archiver, approuver, refuser, désactiver, télécharger, ajouter au panier"),
      anyOf("salir, eliminar, borrar, quitar, cancelar, archivar, aprobar, rechazar, desactivar, descargar, añadir al carrito"),
      anyOf("çıkış, sil, kaldır, iptal, arşivle, onayla, reddet, indir, sepete ekle"),
      anyOf("выход, удалить, отменить, архивировать, одобрить, отклонить, отключить, скачать, в корзину"),
    ].join("|")})(?!\\p{L})`,
    anyOf("خروج, حذف, إزالة, إلغاء, أرشفة, موافقة, رفض, تعطيل, تنزيل, إلى السلة, لغو, بایگانی, دانلود, لاگ آؤٹ, سائن آؤٹ, منسوخ"),
    anyOf("लॉग आउट, लॉगआउट, साइन आउट, हटाएं, मिटाएं, डिलीट, रद्द"),
    anyOf("退出, 登出, 注销, 删除, 移除, 取消, 归档, 批准, 拒绝, 停用, 下载, 加入购物车"),
  ].join("|"),
  "u",
);
// What else may change something. The second half are also names of things: in an address
// (/follow-ups, /leave-requests) they only count alone.
const VERBS = "toggle|unlike|unfollow|upvote|downvote|unstar|unpin|mark all|read all|reopen|restore|duplicate|clone|resend|resume|activate|enable|confirm|assign|unassign|unblock|kick|promote|demote|reset|clear|refund|retry|fulfill?|deny|rotate|(re)?generate|subscribe|convert";
const ALSO_NOUNS = "like|follow|vote|star|pin|mark|complete|finish|close|end|stop|leave|pause|claim|block|ban|empty|void|ship|make|run|select";
const CHANGES_IN_ADDRESS = new RegExp(`^((${VERBS})(?![a-z])|(${ALSO_NOUNS})$)`);
const CHANGES = new RegExp(
  `^(${VERBS}|${ALSO_NOUNS})(?![a-z])|(?<!\\p{L})(${anyOf("markieren, zurücksetzen, leeren, marquer, réinitialiser, vider, marcar, restablecer, vaciar, işaretle, sıfırla, boşalt, отметить, сбросить, очистить")})(?!\\p{L})|${anyOf("إعادة تعيين, रीसेट, 标记, 重置, 清空")}`,
  "u",
);
/** "Add client" and /start are pages, but /cart/add/blue-shirt isn't. */
const CHANGES_WHAT_FOLLOWS = /^(add|copy|send|pay|buy|join|start|save|set)$/;
/** /clients: opening a list only shows it, whatever the link says ("Leave requests"). */
const LIST = /[^s]s$/;
/** Beside a record, only what is known to be a page: its lists (/clients/1/notes) and these. */
const PAGE_OF_RECORD = /^(edit|new|home|dashboard|overview|history|activity|profile|team|calendar|timeline|board|inbox|billing|info|summary)$/;
/** Between a list and a record: /orders/view/3, but not /orders/ship/3. */
const SHOWS_RECORD = /^(view|show|detail|edit|page)$/;
const isRecord = (segment: string | undefined) => !!segment && !/^v\d+$/.test(segment) && (/\d/.test(segment) || pageKind(segment) !== segment);

/** An order's page links to a few things to do with it, and to the rest of the app. */
const MIN_SECTIONS = 5;

/** Longer texts describe a page: "Start free, cancel any time" leads to signing up. */
const MAX_WORDS = 5;
const says = (what: RegExp, text: string) => text.split(/\s+/).length <= MAX_WORDS && what.test(text);
const labels = (names: (string | undefined)[]) => names.map((n) => plain(n ?? "").trim());

const decoded = (path: string) => {
  try {
    return decodeURIComponent(path);
  } catch {
    return path;
  }
};

const segmentsOf = (href: string) =>
  decoded(href.split(/[?#]/)[0])
    .replace(/([a-z])([A-Z])/g, "$1 $2")
    .split("/")
    .filter(Boolean)
    .map((s) => plain(s).replace(/[-_.]+/g, " "));

/**
 * The part of the address that all of a workspace's pages share (/w/12), when most of a page's links
 * are below it: what follows it is a section of the app then, not something done to a record.
 */
export function workspaceIn(paths: string[]): string | undefined {
  const all = new Set(paths);
  const below = new Map<string, number>();
  for (const path of all) {
    const parts = path.split("/");
    const id = parts.findIndex(isRecord);
    if (id < 0 || !parts[id + 1]) continue;
    const prefix = parts.slice(0, id + 1).join("/");
    below.set(prefix, (below.get(prefix) ?? 0) + 1);
  }
  return [...below].find(([, n]) => n >= MIN_SECTIONS && n * 2 > all.size)?.[0];
}

/**
 * Whether opening an address, signed in, surely only shows a page. Names: whatever the link to it
 * says, or shows as an icon. A page skipped by mistake is one page not measured; a link followed by
 * mistake signs the check out, or changes a customer's data.
 */
export function onlyShows(href: string, ...names: (string | undefined)[]): boolean {
  if (FILE.test(href.split(/[?#]/)[0]) || worksOnce(href)) return false;
  const segments = segmentsOf(href);
  if ([...labels(names), ...segments].some((s) => says(ACTS, s))) return false;
  if (!LIST.test(segments.at(-1) ?? "") && labels(names).some((s) => says(CHANGES, s))) return false;
  return !segments.some((s, i) => {
    if (CHANGES_IN_ADDRESS.test(s) || (CHANGES_WHAT_FOLLOWS.test(s) && i < segments.length - 1)) return true;
    // A record's id comes after what it is one of: /2024/pricing and /web3/wallet are pages.
    if (i < 2) return false;
    const before = segments[i - 1];
    if (!isRecord(s)) return isRecord(before) && !LIST.test(s) && !PAGE_OF_RECORD.test(s);
    return LIST.test(segments[i - 2]) && !isRecord(segments[i - 2]) && !isRecord(before) && !LIST.test(before) && !SHOWS_RECORD.test(before);
  });
}

/** The same for a stranger, who has nothing to lose there: only what plainly acts is left alone. */
export function safeForStranger(href: string, ...names: (string | undefined)[]): boolean {
  if (FILE.test(href.split(/[?#]/)[0]) || TOKEN.test(href)) return false;
  // /invite/x7Kd92ma works once; /invite/colleagues is a page.
  if (/\d|[A-Z]|[^-]{20}/.test(HANDED_OUT.exec(href)?.[2] ?? "")) return false;
  return !labels(names).some((s) => says(ACTS, s)) && !segmentsOf(href).some((s) => ACTS.exec(s)?.[0] === s);
}
