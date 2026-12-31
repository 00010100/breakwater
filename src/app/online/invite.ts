import type { RivalView } from "./netRace";

/** Что в адресе или в ссылке Telegram: вызов или приглашение в гонку. */
export type Invite = { kind: "duel" | "room"; id: string };
const PARAM = { duel: "c", room: "r" } as const;

export function inviteFrom(search: string, start = ""): Invite | null {
  const params = new URLSearchParams(search);
  for (const kind of ["duel", "room"] as const) {
    const name = PARAM[kind];
    const id = (params.get(name) ?? (start.startsWith(`${name}_`) ? start.slice(2) : "")).toUpperCase();
    if (/^[A-Z0-9]{4,12}$/.test(id)) return { kind, id };
  }
  return null;
}

/** Ссылка для друга: тот же адрес, по которому игра открыта сейчас. */
export const inviteLink = ({ kind, id }: Invite, at: { origin: string; pathname: string } = location): string =>
  `${at.origin}${at.pathname}?${PARAM[kind]}=${id}`;

/** Адрес этой страницы с приглашением или без него. Остальное в нём не меняется. */
export function withInvite(invite: Invite | null, href: string): string {
  const url = new URL(href);
  for (const name of Object.values(PARAM)) url.searchParams.delete(name);
  if (invite) url.searchParams.set(PARAM[invite.kind], invite.id);
  return url.href;
}

/** Проверка сетевой гонки на плохой связи: параметры в адресе. */
export interface NetOptions {
  /** Добавленная задержка туда и обратно, мс: проверить игру на плохой связи. */
  lag: number;
  view: RivalView;
}

/** ?lag=100 и ?rivals=past в адресе. */
export function netOptions(search: string): NetOptions {
  const params = new URLSearchParams(search);
  const lag = Number(params.get("lag"));
  return { lag: lag > 0 ? Math.min(2000, lag) : 0, view: params.get("rivals") === "past" ? "past" : "now" };
}
