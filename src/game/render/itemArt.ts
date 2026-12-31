import type { ItemId } from "../content/items";

/** Цвет каждого предмета в эффектах. На самих ящиках его нет: что внутри, до подбора не видно. */
export const ITEM_TINT: Record<ItemId, number> = { nitro: 0x6fe04a, shield: 0x46b4ff, impulse: 0xff9a2e, repair: 0x3fe0b4, interceptor: 0xff5b48, emp: 0xb48cff, frenzy: 0xff3d5a };
