// Раскладка клавиш: что делает игрок и какой физической клавишей. Клавиша
// записана кодом KeyboardEvent.code: он одинаков в украинской и английской
// раскладке, а цифровой блок отличается от верхнего ряда.

export const ACTIONS = ["left", "right", "brake", "brake2", "front", "rear", "boost", "dump", "camera", "closer", "farther", "reset"] as const;
export type Action = (typeof ACTIONS)[number];
/** Пустая строка — клавиши нет. Так бывает только у второго тормоза. */
export type KeyMap = Readonly<Record<Action, string>>;
/** Без клавиши обойдётся: у тормоза есть первая. */
const SPARE: Action = "brake2";

export const ACTION_NAME: Readonly<Record<Action | "pause", string>> = {
  left: "Ліворуч",
  right: "Праворуч",
  brake: "Гальмо",
  brake2: "Гальмо",
  front: "Передня зброя",
  rear: "Задня зброя",
  boost: "Предмет",
  dump: "Викинути предмет",
  camera: "Камера",
  closer: "Ближче",
  farther: "Далі",
  reset: "На трасу",
  pause: "Пауза",
};

/** Пауза не переназначается: Esc же и отменяет выбор клавиши. */
export const PAUSE_KEY = "Escape";

export type SchemeId = "arrows" | "ad" | "custom";

const COMMON = { brake: "Space", brake2: "KeyS", dump: "KeyX", camera: "KeyC", closer: "Equal", farther: "Minus", reset: "Backspace" } as const;
export const PRESETS: Readonly<Record<Exclude<SchemeId, "custom">, KeyMap>> = {
  // Рулит правая рука, стреляет левая.
  arrows: { ...COMMON, left: "ArrowLeft", right: "ArrowRight", front: "KeyQ", rear: "KeyE", boost: "KeyR" },
  // Рулит левая рука, стреляет правая.
  ad: { ...COMMON, left: "KeyA", right: "KeyD", front: "KeyJ", rear: "KeyK", boost: "KeyL" },
};
export const SCHEMES: readonly { id: SchemeId; name: string }[] = [
  { id: "arrows", name: "Стрілки" },
  { id: "ad", name: "A / D" },
  { id: "custom", name: "Своя" },
];

/** Что выбрал игрок. Своя раскладка не пропадает, когда он пробует готовую. */
export interface KeySettings {
  scheme: SchemeId;
  custom: KeyMap | null;
}
export const DEFAULT_KEYS: KeySettings = { scheme: "arrows", custom: null };

export const mapOf = ({ scheme, custom }: KeySettings): KeyMap => (scheme === "custom" ? (custom ?? PRESETS.arrows) : PRESETS[scheme]);

export const actionOf = (map: KeyMap, code: string): Action | null => (code === "" ? null : (ACTIONS.find((a) => map[a] === code) ?? null));

/** Чем тормозить: одна или две клавиши. */
export const brakeKeys = ({ brake, brake2 }: KeyMap): string[] => [brake, brake2].filter((code) => code !== "");

/** Клавиши, которые нужны браузеру и системе: с ними гонка закрылась бы на полном ходу. */
const SYSTEM = /^(Escape|Tab|Enter|NumpadEnter|CapsLock|NumLock|ScrollLock|PrintScreen|Pause|ContextMenu|Power|Fn.*|F\d+|(Meta|OS|Alt|Control)(Left|Right)|Browser.*|Media.*|Audio.*|Launch.*|)$/;
export const bindable = (code: string): boolean => !SYSTEM.test(code);

/** Выбрать готовую раскладку или вернуться к своей. */
export const chooseScheme = (keys: KeySettings, scheme: SchemeId): KeySettings => ({
  scheme,
  // Своя начинается с той, что стоит сейчас.
  custom: scheme === "custom" ? (keys.custom ?? mapOf(keys)) : keys.custom,
});

/** Кто уже занял клавишу. null — свободна или это она и есть. */
export function conflictOf(keys: KeySettings, action: Action, code: string): Action | null {
  const taken = actionOf(mapOf(keys), code);
  return taken === action ? null : taken;
}

/** Где искать клавишу действию, если его обычная занята. */
const FALLBACK = ["KeyZ", "KeyV", "KeyB", "KeyN", "KeyG", "KeyH", "KeyP", "KeyO", "KeyI", "KeyU", "KeyY", "Digit1", "Digit2"];

/** Свободная клавиша для действия: сначала обычная, потом любая удобная. */
function spare(map: Partial<Record<Action, string>>, action: Action): string {
  const taken = new Set(Object.values(map));
  return [PRESETS.arrows[action], PRESETS.ad[action], ...FALLBACK].find((code) => !taken.has(code))!;
}

/** Назначить клавишу. Если её занимало другое действие, оно получает прежнюю: без клавиши не остаётся никто. */
export function assign(keys: KeySettings, action: Action, code: string): KeySettings {
  const map = mapOf(keys);
  if (!bindable(code) || map[action] === code) return keys;
  const other = conflictOf(keys, action, code);
  const next = { ...map, [action]: code };
  // Меняться не на что, если второго тормоза ещё не было: соседу ищем свободную.
  if (other) next[other] = map[action] || spare({ ...next, [other]: "" }, other);
  return { scheme: "custom", custom: next };
}

/** Раскладка из записи. Испорченное или повторённое назначение заменяет стандартная раскладка целиком. */
export function repairKeys(raw: unknown): KeySettings {
  const saved = (typeof raw === "object" && raw !== null ? raw : {}) as Partial<Record<keyof KeySettings, unknown>>;
  const from = (typeof saved.custom === "object" && saved.custom !== null ? saved.custom : null) as Record<string, unknown> | null;
  let custom: KeyMap | null = null;
  if (from) {
    const map = Object.fromEntries(ACTIONS.filter((a) => a in from).map((a) => [a, from[a]])) as Record<Action, string>;
    // Второй тормоз появился в версии 0.3. Кто тормозит не пробелом или занял S, выбрал сам: его раскладку не трогаем.
    if (!(SPARE in map)) map[SPARE] = map.brake === PRESETS.arrows.brake && !Object.values(map).includes(PRESETS.arrows[SPARE]) ? PRESETS.arrows[SPARE] : "";
    // Действие, которого в старой записи не было, берёт стандартную клавишу или свободную.
    for (const a of ACTIONS) map[a] ??= spare(map, a);
    const codes = ACTIONS.filter((a) => a !== SPARE || map[a] !== "").map((a) => map[a]);
    if (codes.every((c) => typeof c === "string" && c.length < 30 && bindable(c)) && new Set(codes).size === codes.length) custom = map;
  }
  const scheme = SCHEMES.find((s) => s.id === saved.scheme)?.id ?? DEFAULT_KEYS.scheme;
  return { scheme: scheme === "custom" && !custom ? DEFAULT_KEYS.scheme : scheme, custom };
}

const NAMES: Readonly<Record<string, string>> = {
  Space: "Пробіл",
  Escape: "Esc",
  Backspace: "Backspace",
  ArrowLeft: "←",
  ArrowRight: "→",
  ArrowUp: "↑",
  ArrowDown: "↓",
  ShiftLeft: "Shift ліворуч",
  ShiftRight: "Shift праворуч",
  Minus: "−",
  Equal: "=",
  BracketLeft: "[",
  BracketRight: "]",
  Semicolon: ";",
  Quote: "'",
  Backquote: "`",
  Backslash: "\\",
  IntlBackslash: "\\",
  Comma: ",",
  Period: ".",
  Slash: "/",
  Insert: "Ins",
  Delete: "Del",
  PageUp: "PgUp",
  PageDown: "PgDn",
};
const PAD: Readonly<Record<string, string>> = { Add: "+", Subtract: "−", Multiply: "×", Divide: "/", Decimal: ".", Comma: ",", Equal: "=" };

/** Как назвать клавишу на экране: по надписи на английской раскладке. */
export function keyName(code: string): string {
  if (code === "") return "–";
  if (NAMES[code]) return NAMES[code];
  const plain = /^(?:Key|Digit)(.)$/.exec(code);
  if (plain) return plain[1];
  const pad = /^Numpad(.+)$/.exec(code);
  if (pad) return `Num ${PAD[pad[1]] ?? pad[1]}`;
  return code;
}
