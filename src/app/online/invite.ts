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
