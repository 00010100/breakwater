// Возможности версии 0.5 включаются по отдельности. Решает сервер, игра
// только прячет выключенное. Выключить — не значит удалить: всё, что игроки
// успели сделать, остаётся в базе и вернётся вместе с возможностью.

export const FEATURE_IDS = ["profile", "rooms", "quick", "height", "horizon"] as const;
/** profile — серверный профиль, height — трассы с высотой, horizon — второй кубок. */
export type FeatureId = (typeof FEATURE_IDS)[number];
export type Features = Record<FeatureId, boolean>;

/** Так игра живёт без сервера: сетевого нет, свои трассы на месте. */
export const OFFLINE: Features = { profile: false, rooms: false, quick: false, height: true, horizon: true };
