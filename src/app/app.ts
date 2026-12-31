import { GameAudio } from "../game/audio/sound";
import { type CarId, carOf } from "../game/content/cars";
import { spotsFor } from "../game/content/driftSpots";
import { tuneCar } from "../game/content/upgrades";
import { PRICES } from "../game/content/economy";
import { type LiveryId, type PaintId, paintOf } from "../game/content/paints";
import { type LevelId, RIVALS } from "../game/content/rivals";
import { type TrackId, trackInfo, TRACKS } from "../game/content/tracks";
import type { PartId } from "../game/content/upgrades";
import { isFront, type ModuleId } from "../game/content/weapons";
import { Journal } from "../game/journal";
import { LAPS, Match, type RaceLike } from "../game/match";
import { type CameraMode, DISTANCE_RANGE, nextCamera, snapDistance } from "../game/render/camera";
import type { Detail, RaceView } from "../game/render/raceView";
import { GameRenderer } from "../game/render/scene";
import { buildWorld } from "../game/render/worlds";
import { countFeats, countShots, noFeats, noShots } from "../game/shots";
import { FixedStepLoop } from "../game/sim/loop";
import { cloneCar } from "../game/sim/sim";
import type { CarState } from "../game/sim/types";
import { createCommands } from "../game/sim/types";
import { InputTape } from "../online/inputs";
import { applyOp, type Op } from "../online/ops";
import { openCups, openTracks } from "../online/features";
import type { ArchiveLine, AttemptReply, Leaderboard, LinkChoice, LinkCode, Me, RaceDetails, RacePage, RaceTicket, SeriesLine } from "../online/protocol";
import type { Door, Look, RoomRefusal, RoomRules } from "../online/room";
import { FpsCounter } from "./fps";
import { AccountDesk } from "./online/account";
import { Api, type ApiError, refusalText } from "./online/api";
import { Duels } from "./online/duels";
import { type Invite, inviteFrom, inviteLink, netOptions, withInvite } from "./online/invite";
import { Table } from "./online/room";
import { ServerSync } from "./online/sync";
import { ClickGuard } from "./platform/clickGuard";
import { BrowserInput, chord, typing } from "./platform/input";
import { actionOf, chooseScheme, DEFAULT_KEYS, type KeySettings, mapOf, PAUSE_KEY, type SchemeId } from "./platform/keymap";
import { browserStore } from "./platform/storage";
import { telegramLaunch } from "./platform/telegram";
import { Profile, type ProfileData } from "./profile";
import { FrameWatch } from "./quality";
import { localCup, RaceBook } from "./raceBook";
import type { SteeringMode } from "./platform/input";
import type { StickFeel } from "./platform/stick";
import { type Place, Session } from "./session";
import { loadSettings, type Quality, saveSettings, TEACH_RACES } from "./settings";
import { TrackShelf } from "./tracks";
import { DriftLesson } from "./driftLesson";
import { TrialRide } from "./trialRide";
import { type AccountActions, AccountSheet, type AccountView } from "./ui/account";
import { CAMERA_NAME, CameraSheet, distanceText } from "./ui/cameraSheet";
import { ControlsSheet } from "./ui/controls";
import { CupSheet } from "./ui/cup";
import { type DuelOutcome, DuelResults } from "./ui/duel";
import { carBeside, type GarageTab } from "./ui/garage";
import type { Mode } from "./ui/home";
import { Hud } from "./ui/hud";
import { Menu, type MenuActions } from "./ui/menu";
import { Notice } from "./ui/notice";
import { type RecordsTab, RecordsSheet } from "./ui/records";
import { Results } from "./ui/results";
import { RoomSheet } from "./ui/room";
import type { ScreenView } from "./ui/screen";
import { Sheet } from "./ui/sheet";
import { MODULE_NAME } from "./ui/words";

const QUALITIES: readonly Quality[] = ["auto", "simple", "full"];
/** Где учат дрифту. */
const LESSON_TRACK: TrackId = "terminal-07";
const NO_TRACK = "Не вдалося завантажити трасу. Перевір інтернет і спробуй ще раз.";
/** Почему комната закрылась или не открылась. Про своё же второе окно спрашивает сама комната. */
const ROOM_CLOSED: Record<Exclude<RoomRefusal, "elsewhere" | "racing"> | "track", string> = {
  track: NO_TRACK,
  "not-found": "Такої кімнати вже немає. Попроси нове посилання",
  full: "У кімнаті немає вільних місць або заїзд уже почався",
  taken: "Гонку відкрито в іншому вікні",
  "old-rules": "Гра і сервер різних версій. Онови сторінку",
  later: "Кубок збережено у вкладці «Онлайн»",
  off: "Цей режим зараз вимкнено",
  unauthorized: "Сервер не впізнав профіль",
  "bad-request": "Сервер не зрозумів запит",
  busy: "Сервер зайнятий. Спробуй за хвилину",
};
/** Последний на трассе в сетевой гонке: чем обернётся досрочное завершение. */
const LAST_STAKES = "Завершиш зараз: останнє місце, DNF, без кредитів. Доїдеш: місце і час підуть в історію.";
/** Дистанцию записываем через столько после последнего щелчка колеса, мс. */
const ZOOM_REST_MS = 500;
/** Один щелчок обычного колеса. Тачпад присылает много мелких, они складываются. */
const WHEEL_NOTCH = 100;
/** Столько после финиша этапа кубка соперники едут на экране, секунды. Потом их гонку досчитываем без картинки. */
const CUP_LIVE_SECONDS = 1;
/** Сколько миллисекунд кадра занимает досчёт. */
const CONCLUDE_MS = 8;
/** Ближе этого к финишу последнего уже не отвлекаем выбором, метры. */
const NEARLY_HOME = 220;

/** Мышь значит компьютер: на нём есть клавиатура. */
const withMouse = typeof window.matchMedia !== "function" || window.matchMedia("(any-pointer: fine)").matches;

/** Запуск игры: меню, гараж и заезды на одном canvas. Вызывать после загрузки физики. */
export function startApp(root: HTMLElement): void {
  const settings = loadSettings();
  const store = browserStore();
  // Профиль читает старые настройки, поэтому создаётся до их перезаписи.
  let profile = new Profile(store, settings.free);
  const api = new Api();
  const desk = new AccountDesk(api, store, telegramLaunch());
  /** Профиль на сервере. null — ещё не подключались. */
  let sync: ServerSync | null = null;
  const duels = new Duels(api, desk);
  /** Заезд, который проверит сервер: билет и запись нажатий. */
  let run: { ticket: RaceTicket; tape: InputTape } | null = null;
  const session = new Session();
  const guard = new ClickGuard(window);
  const shelf = new TrackShelf();
  const book = new RaceBook();
  const renderer = new GameRenderer(root);
  const { garage } = renderer;
  const audio = new GameAudio(!settings.sound);
  const commands = createCommands();
  const watch = new FrameWatch();
  /** Журнал боя: пишется только в отладке, строки видны в консоли браузера. */
  const journal = new Journal((note) => console.info("[breakwater]", note));
  const jot = (details: Record<string, unknown>): void => {
    if (settings.debug) journal.mark("cup", details);
  };
  /** Выстрелы игрока в этом заезде. */
  let shots = noShots();
  let feats = noFeats();
  /** Собранная трасса: сцена и гонка с ботами на ней. */
  let stage: { track: TrackId; match: Match; view: RaceView } | null = null;
  /** Трасса, которую просили последней: её сцена и останется. */
  let wanted: TrackId = "";
  let mounting: Promise<void> | null = null;
  /** Испытание или урок дрифта, которые сейчас на экране. null — едет гонка с ботами. */
  let trial: TrialRide | DriftLesson | null = null;
  let duel: DuelOutcome | null = null;
  /** Играют в другом окне: в сетевой гонке машину этого окна ведёт сервер. */
  let away = false;
  /** Ждём трассу под шторкой: кнопки и клавиши не работают. */
  let loading = false;
  /** Последнему уже предложили закончить заезд. */
  let offered = false;
  /** Сколько секунд прошло с финиша игрока на этапе кубка. */
  let sinceFinish = 0;
  /** Начатый кубок зовёт продолжить. */
  let mode: Mode = profile.cupRace > 0 ? "cup" : "single";
  /** Машина на подиуме. Может быть ещё не куплена. */
  let viewed: CarId = profile.data.car;
  let prev: CarState[] = [];
  /** Настройки открыты из меню. */
  let settingsOpen = false;
  let accountOpen = false;
  /** Раскладка открыта поверх настроек или паузы. */
  let controlsOpen = false;
  let cameraOpen = false;
  let shownCode: AccountView["code"] = null;
  let linkChoice: (LinkChoice & { code: string }) | null = null;
  /** Игрок закрыл итоги сетевой гонки и смотрит за остальными. */
  let watching = false;
  /** До чего автоматика уже упростила графику. */
  let eased: Detail = "full";

  const carsNow = ({ sim }: RaceLike) => sim.racers.map((r) => cloneCar(r.car));
  /** Что едет на экране. */
  const riding = (): RaceLike | null => table.race ?? trial?.race ?? stage?.match ?? null;
  /** Гонка идёт и ждёт игрока. Сетевая не ждёт никого. */
  const live = (): boolean => {
    const race = riding();
    return race !== null && !table.race && race.sim.countdown === 0 && race.player.race.finish === null;
  };
  /** Игрок остался на трассе один: заезд можно закончить раньше. */
  const left = (): boolean => !table.race && !trial && stage !== null && stage.match.last && !book.outcome;
  const nextTrack = (): TrackId =>
    mode === "cup" ? profile.cupTrack : ((mode === "duel" && duels.challenge?.track) || profile.data.track);
  /** Сейчас открыт профиль с сервера. */
  const online = (): boolean => sync !== null && profile === sync.profile;
  /** Изменить профиль. На сервер уходит само действие, а не то, что получилось. */
  const act = (op: Op): boolean => (sync && online() ? sync.act(op) : applyOp(profile, op));

  /** Собрать сцену заезда на трассе. Прежняя освобождается, машины и эффекты остаются. */
  const mount = (track: TrackId): Promise<void> => {
    if (stage?.track === track && wanted === track) return Promise.resolve();
    if (mounting && wanted === track) return mounting;
    wanted = track;
    const task = (async () => {
      const { track: road, routes } = await shelf.get(track);
      const world = await buildWorld(road, routes, renderer.materials);
      // Пока трасса грузилась, выбрали другую.
      if (wanted !== track) return world.dispose();
      const match = new Match(road, Date.now() % 1e6, profile.setup, routes);
      const view = renderer.loadRace(match, world, settings.camera);
      view.setReach(settings.distance);
      view.setTied(settings.tied);
      view.dynamic = settings.dynamic;
      stage?.match.sim.dispose();
      dropTrial();
      stage = { track, match, view };
      match.choosePaint(profile.data.paint);
      view.dress(profile.data.livery);
      view.debug.group.visible = settings.debug;
    })();
    mounting = task.finally(() => {
      if (wanted === track) mounting = null;
    });
    // Провал заранее начатой загрузки не беда: её повторит старт заезда.
    mounting.catch(() => {
      if (wanted === track) wanted = stage?.track ?? "";
    });
    return mounting;
  };

  /** Чья машина и какой этап стоят на витрине кубка. Пусто — витрины нет. */
  let posed = "";
  let posing = 0;
  /** Сколько экрана в меню закрыто панелями, доли. */
  let covered = { right: 0, bottom: 0 };

  /** На вкладке «Кубки» за панелью видно место следующего этапа. false — оно ещё не собрано, пока там гараж. */
  const pose = (): boolean => {
    if (!stage || session.place !== "home" || mode !== "cup" || stage.track !== profile.cupTrack || loading || table.race) {
      if (stage && posed) stage.view.staged = false;
      posed = "";
      return false;
    }
    const { match, view, track } = stage;
    const { car, paint, livery, front, rear } = profile.data;
    const key = [track, car, paint, livery, front, rear].join();
    view.staged = true;
    view.framed(covered.right, covered.bottom);
    if (posed === key) return true;
    posed = key;
    match.choosePaint(paint);
    match.equip(profile.setup);
    match.restart();
    view.show(match);
    view.dress(livery);
    view.reset();
    return true;
  };

  /** Заранее собрать место этапа, на котором игрок остановился: листает он быстрее, чем оно строится. */
  const prepare = (): void => {
    clearTimeout(posing);
    if (session.place !== "home" || mode !== "cup" || stage?.track === profile.cupTrack) return;
    posing = window.setTimeout(() => {
      if (session.place === "home" && mode === "cup" && !loading) mount(profile.cupTrack).catch(() => undefined);
    }, 350);
  };

  /** Этап кубка окончен, а места ещё не все: досчитать сейчас же, пока результат не потерялся. */
  const settleStage = (): void => {
    if (!stage || !book.counting(stage.match)) return;
    stage.match.conclude();
    book.watch(stage.match);
  };

  const go = (place: Place): void => {
    guard.hold();
    settleStage();
    cups.hide();
    session.go(place);
    settingsOpen = false;
    accountOpen = false;
    controlsOpen = false;
    cameraOpen = false;
    root.dataset.place = place;
    // Кнопка старта больше не должна ловить пробел и Enter.
    if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
    menu.show(place);
    hud.show(place === "race");
    viewed = profile.data.car;
    menu.garage.picked = profile.data.front;
    if (place !== "race") {
      book.leave();
      audio.idle();
      garage.show(place === "home" ? "home" : shotOf(menu.garage.shown));
    }
    refresh();
  };

  const dropTrial = (): void => {
    trial?.dispose();
    trial = null;
    duel = null;
  };

  /** Сетевая игра: комнату и заезды в ней ведёт сервер. */
  const table = new Table(
    api,
    desk,
    browserStore(true),
    {
      prepare: async (track) => {
        await ready(track);
        return shelf.get(track);
      },
      begin(race): void {
        if (!stage) return;
        dropTrial();
        book.leave();
        run = null;
        watching = false;
        stage.view.show(race);
        hud.bind(race);
        hud.reset(settings.taught < TEACH_RACES, race.player.fighter.loadout);
        settings.races += 1;
        settings.taught += 1;
        present(race, stage.view);
      },
      changed: () => {
        const pay = table.room?.result?.mine;
        // Награду начислил сервер: забрать свежий профиль, когда итог записан.
        if (pay && paidFor !== table.room!.result!.race) {
          paidFor = table.room!.result!.race;
          void meet().catch(() => undefined);
        }
        // Заезд начался без меня или комната вернулась к сбору: сцены за спиной больше нет.
        if (session.place === "race" && table.room && !table.race) go("home");
        refresh();
      },
      closed(reason): void {
        keepInvite(null);
        if (session.place === "race") go("home");
        if (reason !== "elsewhere" && reason !== "racing") notice.say(ROOM_CLOSED[reason], reason === "later" ? "good" : "bad");
        if (reason === "later") void meet().catch(() => undefined);
        refresh();
      },
    },
    netOptions(location.search),
  );
  /** За какую гонку профиль уже обновили. */
  let paidFor = "";
  const myLook = (): Look => {
    const { car, paint, front, rear } = profile.data;
    return { car, paint, front, trap: rear, drift: settings.drift };
  };

  /** Открыть комнату, войти в неё по коду или встать в очередь. */
  const enterRoom = async (door: Door, takeover = false): Promise<void> => {
    mode = "online";
    try {
      await behindVeil("З'єднуємося з сервером…", () => table.enter(door, myLook(), takeover));
    } catch (error) {
      notice.say(`Онлайн не відкрився: ${refusalText(error)}`, "bad");
    }
    refresh();
  };

  /** Условия новой комнаты: то, что выбрано на соседних вкладках. */
  const roomRules = (): RoomRules => ({ track: profile.data.track, cup: null, bots: true, level: profile.data.level, own: false });

  /** Свежий ответ сервера обо мне: профиль, рейтинг, начатые кубки. */
  const meet = async (): Promise<void> => {
    const asked = desk.enter();
    refresh();
    try {
      await asked;
      await sync?.refresh();
    } finally {
      refresh();
    }
  };

  /** Показать подготовленный заезд с чистого листа. */
  const present = (race: RaceLike, view: RaceView): void => {
    view.staged = false;
    posed = "";
    view.dress(profile.data.livery);
    view.reset();
    shots = noShots();
    feats = noFeats();
    prev = carsNow(race);
    input.clear();
    loop.reset();
    watch.reset();
    go("race");
  };

  /** Гонка с ботами на уже собранной трассе. ticket — билет сервера: зерно и право на награду. */
  const begin = (ticket: RaceTicket | null): void => {
    if (!stage) return;
    const { track, match, view } = stage;
    dropTrial();
    match.choosePaint(profile.data.paint);
    match.equip(profile.setup);
    match.level = ticket?.level ?? profile.levelFor(mode === "cup");
    match.drift = ticket?.drift ?? settings.drift;
    match.restart(ticket?.seed);
    journal.notes.length = 0;
    offered = false;
    sinceFinish = 0;
    run = ticket && { ticket, tape: new InputTape() };
    view.show(match);
    hud.bind(match);
    hud.reset(settings.taught < TEACH_RACES, profile.setup.loadout);
    settings.races += 1;
    settings.taught += 1;
    book.open(profile, {
      mode: mode === "cup" ? "cup" : "single",
      track,
      level: match.level,
      car: profile.data.car,
      cup: ticket?.cup ?? profile.run?.id ?? localCup(),
      unpaid: online() && !ticket,
    });
    present(match, view);
  };

  /** Заезд на время: по условиям вызова или на своей машине. */
  const beginTrial = (): void => {
    const kit = stage && shelf.ready(stage.track);
    if (!stage || !kit) return;
    const { view, track } = stage;
    const { challenge } = duels;
    dropTrial();
    book.leave();
    run = null;
    const { car } = profile.data;
    trial = new TrialRide(kit, challenge ?? { track, car, levels: profile.levels() }, profile.data.paint, challenge?.ghost ?? null);
    view.show(trial.race);
    view.ghost = trial.ghostCar;
    hud.bind(trial.race, true, trial.rival);
    hud.reset(false, profile.setup.loadout);
    present(trial.race, view);
  };

  /** Урок дрифта: одна дуга, подсказки и разбор каждой попытки. */
  const beginLesson = (): void => {
    const kit = stage && shelf.ready(stage.track);
    const [spot] = stage ? spotsFor(stage.track, "plain") : [];
    if (!stage || !kit || !spot) return;
    dropTrial();
    book.leave();
    run = null;
    const lesson = new DriftLesson(kit.track, tuneCar(carOf(profile.data.car), profile.levels()), profile.data.paint, spot);
    trial = lesson;
    stage.view.show(lesson.race);
    stage.view.ghost = null;
    hud.bind(lesson.race, true);
    hud.reset(false, profile.setup.loadout);
    present(lesson.race, stage.view);
  };

  /** Испытание проехано: показать время, а по вызову ещё и отправить на проверку. */
  const finishTrial = ({ record, rival }: TrialRide): void => {
    if (!record) return;
    const { challenge } = duels;
    duel = { run: record, against: rival, state: "local", why: "", challenge, link: null };
    if (challenge) void judgeTrial(duel, () => duels.attempt(challenge.id, record));
  };

  /** Сервер повторяет заезд. Пока он думает, итог уже на экране. */
  const judgeTrial = async (shown: DuelOutcome, send: () => Promise<AttemptReply>): Promise<void> => {
    let now: DuelOutcome = { ...shown, state: "checking" };
    duel = now;
    const update = (next: Partial<DuelOutcome>) => {
      // Игрок уже поехал снова: старый ответ на экран не лезет.
      if (duel === now) duel = now = { ...now, ...next };
    };
    try {
      const { challenge } = await send();
      update({ state: "done", challenge, link: inviteLink({ kind: "duel", id: challenge.id }) });
      keepInvite({ kind: "duel", id: challenge.id });
    } catch (error) {
      update({ state: "failed", why: refusalText(error) });
    }
    refresh();
  };

  /** Адрес страницы помнит открытый вызов или комнату: перезагрузка их не теряет. */
  const keepInvite = (invite: Invite | null): void => {
    const next = withInvite(invite, location.href);
    if (next !== location.href) history.replaceState(null, "", next);
  };

  const openChallenge = async (id: string): Promise<void> => {
    try {
      await behindVeil("Відкриваємо виклик…", () => duels.open(id));
      mode = "duel";
      keepInvite({ kind: "duel", id });
      // Трасса друга может быть не та, что собрана заранее.
      mount(nextTrack()).catch(() => undefined);
    } catch (error) {
      notice.say(`Виклик не відкрився: ${refusalText(error)}`, "bad");
    }
    refresh();
  };

  /** Долгое дело под шторкой: кнопки и клавиши ждут. */
  const behindVeil = async <T>(text: string, work: () => Promise<T>): Promise<T> => {
    loading = true;
    notice.busy(text);
    await painted();
    try {
      return await work();
    } finally {
      loading = false;
      notice.busy(null);
    }
  };

  /** Взять у сервера билет и поехать. Без сервера обычная гонка идёт без награды, а кубок ждёт. */
  const race = async (): Promise<void> => {
    if (!sync || !online()) return begin(null);
    const track = nextTrack();
    loading = true;
    let ticket: RaceTicket | null = null;
    try {
      ticket = await sync.ticket(mode === "cup" ? { cup: profile.data.pack } : { track }, settings.drift);
      if (ticket.track !== track) await sync.refresh();
    } catch (error) {
      notice.say(`${refusalText(error)}: ${mode === "cup" ? "кубок почекає" : "заїзд без нагороди"}`, "bad");
      if (mode === "cup") return go("home");
    } finally {
      loading = false;
    }
    if (ticket && ticket.track !== track) {
      notice.say("Кубок уже поїхав далі в іншому вікні", "bad");
      return go("home");
    }
    begin(ticket);
  };

  /** Собрать трассу под шторкой, если она ещё не собрана. */
  const ready = async (track: TrackId): Promise<void> => {
    if (stage?.track === track && wanted === track) return;
    await behindVeil(`Готуємо трасу «${trackInfo(track).name}»…`, () => mount(track));
  };

  const startRace = async (): Promise<void> => {
    if (loading) return;
    if (mode === "online") return actions.quickPlay();
    if (mode === "duel" && duels.challenge && !duels.challenge.open) {
      notice.say("Умови цього виклику вже змінилися. Закрий його і кинь новий.", "bad");
      return;
    }
    // Итог этапа записан до того, как спросим следующую трассу.
    settleStage();
    book.leave();
    try {
      await ready(nextTrack());
    } catch (error) {
      console.error(error);
      notice.say(NO_TRACK, "bad");
      go("home");
      return;
    }
    if (mode === "duel") beginTrial();
    else await race();
  };

  /** Покупка: звук и ответ, если денег не хватило. */
  const buy = (price: number | null, done: () => boolean, name: string): boolean => {
    if (price === null) return false;
    if (sync && online() && sync.cutOff) {
      void sync.refresh().catch(() => undefined);
      notice.say("Немає зв'язку з сервером: гроші не списано. Поки що можна потренуватися", "bad");
      return false;
    }
    if (!done()) {
      notice.say(`Бракує кредитів: ${price - profile.data.credits}`, "bad");
      return false;
    }
    audio.play("coin", 0.8);
    if (name) notice.say(name, "good");
    return true;
  };

  /** Другой профиль или стёртый прогресс: всё показать заново. */
  const reload = (): void => {
    if (mode === "single" || mode === "cup") mode = profile.cupRace > 0 ? "cup" : "single";
    viewed = profile.data.car;
    menu.garage.picked = profile.data.front;
    refresh();
  };

  /** Открыть профиль по настройкам: пробный, с сервера или из браузера. */
  const openProfile = (): void => {
    profile = settings.free ? new Profile(store, true) : settings.server && sync ? sync.profile : new Profile(store);
    reload();
  };

  /** Сервер прислал профиль, который отличается от нашего, или отказал. */
  const onServer = (error: ApiError | null): void => {
    if (error) notice.say(refusalText(error), "bad");
    if (session.place === "race") return;
    refresh();
  };

  /** Сервер узнал игрока: дальше его профиль ведёт он. */
  const adopt = (me: Me): void => {
    sync = new ServerSync(api, store, me, onServer);
    if (desk.launch && desk.telegramReady) settings.server = true;
    void sync.deliver();
  };

  /** Войти на сервер. Не вышло — игра идёт дальше с прогрессом браузера. */
  const connect = async (work: () => Promise<Me> = () => desk.enter()): Promise<boolean> => {
    try {
      adopt(await behindVeil("З'єднуємося з сервером…", work));
      return true;
    } catch (error) {
      notice.say(`${refusalText(error)}. Граємо з прогресом браузера.`, "bad");
      return false;
    }
  };

  /** Запрос из панели профиля: ошибку показать, панель обновить. */
  const ask = async (work: () => Promise<void>): Promise<void> => {
    try {
      await work();
    } catch (error) {
      notice.say(refusalText(error), "bad");
    }
    refresh();
  };

  /** Открыть другой профиль: по коду, через Telegram или вернуться к гостю. */
  const moveTo = (work: () => Promise<Me>, done: string): Promise<void> =>
    ask(async () => {
      adopt(await behindVeil("Відкриваємо профіль…", work));
      settings.server = true;
      settings.free = false;
      shownCode = null;
      openProfile();
      notice.say(done, "good");
    });

  /** Показать код и убрать его, когда он перестанет действовать. */
  const showCode = async (path: string, use: "device" | "telegram"): Promise<void> => {
    const { code, seconds } = await api.post<LinkCode>(path);
    shownCode = { text: code, use };
    if (use === "telegram") void waitForLink(code, seconds);
    else
      window.setTimeout(() => {
        if (shownCode?.text !== code) return;
        shownCode = null;
        refresh();
      }, seconds * 1000);
  };

  const account: AccountActions = {
    useProgress(where): void {
      void ask(async () => {
        if (where === "server" && !sync && !(await connect())) return;
        settings.server = where === "server";
        settings.free = false;
        openProfile();
      });
    },
    rename: (name) =>
      void ask(async () => {
        await desk.rename(name);
        notice.say("Ім'я збережено", "good");
      }),
    askDevice: () => void ask(() => showCode("devices", "device")),
    askCode: () => void ask(() => showCode("link", "telegram")),
    enterCode(code): void {
      if (desk.launch) void ask(async () => void (linkChoice = { code, ...(await api.post<LinkChoice>("link/look", { code })) }));
      else void moveTo(() => desk.useCode(code), "Готово: тут і там один профіль. Прогрес цього браузера лежить окремо");
    },
    loginTelegram(): void {
      location.href = "/api/auth/telegram";
    },
    confirmLink: (keep) =>
      void ask(async () => {
        if (!linkChoice) return;
        await api.post("link/confirm", { code: linkChoice.code, keep });
        linkChoice = null;
        if (await connect()) openProfile();
        notice.say("Готово: тепер профіль один", "good");
      }),
    archive: () =>
      void ask(async () => {
        await api.post<ArchiveLine[]>("me/archives", { data: new Profile(store).data });
        notice.say("Збережено в архів з позначкою «Локально»", "good");
      }),
    signOut: () => void moveTo(() => desk.signOut(), "Вийшли. На інших пристроях профіль відкрито, як і був"),
    records: (tab) => actions.records(tab),
    closeAccount(): void {
      guard.hold();
      accountOpen = false;
      shownCode = null;
      linkChoice = null;
      refresh();
    },
  };

  /** Пока код на экране, спрашиваем сервер, не ввели ли его в Telegram. */
  const waitForLink = async (code: string, seconds: number): Promise<void> => {
    const until = performance.now() + seconds * 1000;
    const waiting = () => shownCode?.text === code;
    while (waiting() && performance.now() < until) {
      await new Promise((done) => setTimeout(done, 3000));
      const me = await desk.enter().catch(() => null);
      if (!waiting() || !me?.account.telegram) continue;
      shownCode = null;
      adopt(me);
      openProfile();
      notice.say("Telegram прив'язано", "good");
      return;
    }
    if (waiting()) shownCode = null;
    refresh();
  };

  const actions = {
    race: () => void startRace(),
    onward: () => void startRace(),
    restart: () => {
      // Гонку кубка после финиша не переигрывают.
      if (!stage || loading || table.race) return;
      if (trial instanceof DriftLesson) beginLesson();
      else if (trial) beginTrial();
      else if (!book.final && !book.counting(stage.match)) void race();
    },
    home: () => go("home"),
    garage: () => {
      if (table.race) return actions.leaveRoom();
      const from = session.place;
      go("garage");
      if (from === "race") garage.snap();
    },
    chooseMode(next: Mode): void {
      mode = next;
      // Имя, рейтинг и начатые кубки знает только сервер.
      if (next === "online" && !desk.account) void meet().catch(() => undefined);
      else refresh();
    },
    stepTrack(by: number): void {
      const list = openTracks(desk.features);
      const at = list.findIndex((t) => t.id === profile.data.track);
      act({ type: "chooseTrack", track: list[(at + by + list.length) % list.length].id });
      refresh();
    },
    stepPack(by: number): void {
      const list = openCups(desk.features);
      const at = list.findIndex((c) => c.id === profile.data.pack);
      act({ type: "choosePack", pack: list[(at + by + list.length) % list.length].id });
      refresh();
    },
    chooseLevel(level: LevelId): void {
      act({ type: "chooseLevel", level });
      refresh();
    },
    closeDuel(): void {
      duels.close();
      keepInvite(null);
      refresh();
    },
    // ─── Онлайн ─────────────────────────────────────────────────────────
    quickPlay: () => void enterRoom({ to: "quick" }),
    createRoom: () => void enterRoom({ to: "new", rules: roomRules() }),
    joinRoom: (code: string) => void enterRoom({ to: "code", code }),
    resumeSeries(id: string): void {
      records.hide();
      accountOpen = false;
      void enterRoom({ to: "series", id });
    },
    challenge: () => actions.chooseMode("duel"),
    connect: () => void ask(meet),
    records(tab: RecordsTab): void {
      records.show(tab);
      refresh();
    },
    closeRecords(): void {
      guard.hold();
      refresh();
    },
    leaveRoom(): void {
      table.leave();
      keepInvite(null);
      go("home");
      // Начатый кубок и рейтинг могли измениться.
      void meet().catch(() => undefined);
    },
    readyRoom: (on: boolean) => table.ready(on, myLook()),
    setRules: (rules: RoomRules) => table.setRules(rules),
    laterCup: () => table.later(),
    takeBots: () => table.agree(),
    goThere(): void {
      const { blocked } = table;
      if (!blocked) return;
      void enterRoom(blocked.reason === "racing" && blocked.code ? { to: "code", code: blocked.code } : blocked.door, true);
    },
    trainInstead(): void {
      table.leave();
      mode = "single";
      void startRace();
    },
    watchNext(): void {
      const { race } = table;
      if (!race?.watchNext()) return;
      watching = true;
      stage?.view.snapCamera();
      refresh();
    },
    again: () => void startRace(),
    dare(): void {
      const record = trial?.record;
      if (duel && record) void judgeTrial(duel, () => duels.create(record));
    },
    copied: (done: boolean) => notice.say(done ? "Посилання скопійовано" : "Скопіюй посилання з поля вручну", done ? "good" : ""),
    dropCup(): void {
      act({ type: "dropCup", pack: profile.data.pack });
      refresh();
    },
    cupHistory: () => {
      jot({ opened: "history", kept: profile.data.cups.length });
      cups.history();
    },
    cupTable: () => {
      jot({ opened: "table", stages: profile.cupRace });
      cups.table();
    },
    tab(tab: GarageTab): void {
      garage.show(shotOf(tab));
      refresh();
    },
    pickModule(id: ModuleId): void {
      menu.garage.picked = id;
      if (!profile.isFitted(id) && act({ type: "fit", module: id })) audio.play("clank", 0.6);
      garage.show(isFront(id) ? "front" : "rear");
      refresh();
    },
    upgradeModule(id: ModuleId): void {
      const own = profile.module(id);
      if (own) buy(profile.modulePrice(id), () => act({ type: "upgradeModule", module: id }), "");
      else buy(PRICES.shotgun, () => act({ type: "buyModule", module: id }), "Дробовик твій і вже на даху");
      refresh();
    },
    toggleAlt(id: ModuleId): void {
      if (act({ type: "setAlt", module: id, alt: !profile.module(id)?.alt })) audio.play("clank", 0.6);
      refresh();
    },
    stepCar(by: number): void {
      viewed = carBeside(viewed, by);
      act({ type: "chooseCar", car: viewed });
      audio.play("drop", 0.5);
      refresh();
    },
    buyCar(): void {
      buy(PRICES.car, () => act({ type: "buyCar", car: viewed }), `«${carOf(viewed).name}» твій`);
      refresh();
    },
    upgradePart(id: PartId): void {
      if (profile.ownsCar(viewed)) buy(profile.partPrice(id), () => act({ type: "upgradePart", part: id }), "");
      refresh();
    },
    choosePaint(paint: PaintId): void {
      if (paint !== profile.data.paint) audio.play("drop", 0.5);
      act({ type: "choosePaint", paint });
      refresh();
    },
    chooseLivery(id: LiveryId): void {
      if (act({ type: "chooseLivery", livery: id })) audio.play("drop", 0.5);
      else notice.say("Цю ліврею дають за перемогу в кубку");
      refresh();
    },
    toggleFree(): void {
      settings.free = !settings.free;
      openProfile();
      notice.say(settings.free ? "Усе відкрито. Нагороди й прогрес не змінюються." : "Звичайний прогрес повернуто");
    },
    resetProgress(): void {
      act({ type: "reset" });
      reload();
      notice.say("Прогрес стерто");
    },
    settings(): void {
      settingsOpen = true;
      refresh();
    },
    close(): void {
      guard.hold();
      settingsOpen = false;
      refresh();
    },
    account(): void {
      settingsOpen = false;
      accountOpen = true;
      refresh();
      // Имя и вход через Telegram знает только сервер.
      if (!desk.account) void ask(async () => void (await desk.enter()));
    },
    pause(): void {
      if (loading || book.outcome) return;
      // После своего финиша пауза возвращает к итогам.
      if (watching) {
        watching = false;
        return refresh();
      }
      if (riding()?.player.race.finish !== null) return;
      session.pause();
      input.clear();
      audio.idle();
      refresh();
    },
    resume(): void {
      controlsOpen = false;
      cameraOpen = false;
      session.unpause(live());
      input.clear();
      loop.reset();
      refresh();
    },
    /** Соперники доехали, и последний решил не доезжать. */
    retire(): void {
      if (table.race) {
        table.retire();
        return actions.resume();
      }
      if (!stage || !left()) return;
      // В кубке брошенный этап идёт в зачёт, и серверу нужна его запись. Остальное сгорает вместе с билетом.
      if (book.retire(stage.match) && run) void sync?.finish(run.ticket, run.tape.encode(), true);
      run = null;
      session.unpause(false);
      input.clear();
      refresh();
    },
    toggleSound(): void {
      settings.sound = !settings.sound;
      audio.setMuted(!settings.sound);
      refresh();
    },
    controls(): void {
      controlsOpen = true;
      refresh();
    },
    closeControls(): void {
      guard.hold();
      controlsOpen = false;
      settings.keysNews = settings.steerNews = false;
      refresh();
    },
    setKeys(keys: KeySettings): void {
      settings.keys = keys;
      refresh();
    },
    chooseScheme: (scheme: SchemeId) => actions.setKeys(chooseScheme(settings.keys, scheme)),
    resetKeys: () => actions.setKeys(DEFAULT_KEYS),
    setDumpButton(on: boolean): void {
      settings.dumpButton = on;
      refresh();
    },
    chooseSteering(mode: SteeringMode): void {
      settings.steering = mode;
      input.clear();
      refresh();
    },
    chooseFeel(feel: StickFeel): void {
      settings.feel = feel;
      refresh();
    },
    showStick(on: boolean): void {
      settings.showStick = on;
      refresh();
    },
    camera(): void {
      cameraOpen = true;
      // Из меню показываем машину на старте выбранной трассы.
      if (session.place !== "race" && stage) {
        stage.view.show(stage.match);
        stage.view.dress(profile.data.livery);
        stage.view.reset();
      }
      refresh();
    },
    closeCamera(): void {
      guard.hold();
      cameraOpen = false;
      refresh();
    },
    chooseCamera(mode: CameraMode): void {
      settings.camera = mode;
      stage?.view.setCameraMode(mode);
      refresh();
    },
    nextCamera(): void {
      actions.chooseCamera(nextCamera(settings.camera));
      hud.say(`Камера: ${CAMERA_NAME[settings.camera]}`, 1.6);
    },
    setDistance(value: number, live: boolean): void {
      settings.distance = snapDistance(value);
      // На паузе и в меню заезд стоит: показать новую дистанцию сразу.
      stage?.view.setReach(settings.distance, session.running || table.race !== null);
      if (live) cameraSheet.sync(settings, simpleNow());
      else refresh();
    },
    setTied(on: boolean): void {
      settings.tied = on;
      stage?.view.setTied(on);
      refresh();
    },
    setDynamic(on: boolean): void {
      settings.dynamic = on;
      refresh();
    },
    setStreaks(on: boolean): void {
      settings.streaks = on;
      refresh();
    },
    toggleDrift(): void {
      settings.drift = !settings.drift;
      refresh();
      const from = session.place === "race" ? " з наступного заїзду" : "";
      notice.say(settings.drift ? `Дрифт${from}: у повороті коротко натисни гальмо і кермуй далі` : `Дрифт вимкнено${from}`);
    },
    /** Урок идёт на трассе, где дуга длинная и ровная. */
    learnDrift(): void {
      if (loading || table.busy) return;
      settleStage();
      void ready(LESSON_TRACK).then(beginLesson, (error: unknown) => {
        console.error(error);
        notice.say(NO_TRACK, "bad");
      });
    },
    nextQuality(): void {
      settings.quality = QUALITIES[(QUALITIES.indexOf(settings.quality) + 1) % QUALITIES.length];
      eased = "full";
      watch.reset();
      refresh();
    },
    toggleDebug(): void {
      settings.debug = !settings.debug;
      if (stage) stage.view.debug.group.visible = settings.debug;
      refresh();
    },
  } satisfies MenuActions & Record<string, unknown>;

  const cars = RIVALS.length + 1;
  const hud = new Hud(root, cars, actions.pause);
  const results = new Results(root, actions);
  const duelResults = new DuelResults(root, actions);
  const menu = new Menu(root, LAPS, shelf, actions);
  /** Итоги и история кубков. */
  const cups = new CupSheet(root, () => profile, online, {
    seen: (id) => {
      if (!profile.cupOf(id)?.seen) act({ type: "seeCup", cup: id });
    },
    closed: () => (session.place === "home" ? refresh() : go("home")),
    newCup(): void {
      mode = "cup";
      void startRace();
    },
  });
  const sheet = new Sheet(root, actions);
  const accountSheet = new AccountSheet(root, account);
  const cameraSheet = new CameraSheet(root, actions);
  const controls = new ControlsSheet(root, settings.keys, !withMouse, actions);
  const roomSheet = new RoomSheet(root, actions);
  /** История, рейтинг и рекорды: всё это знает только сервер. */
  const records = new RecordsSheet(
    root,
    {
      races: (filter, before) => api.get<RacePage>(`me/races?${new URLSearchParams({ ...(filter as Record<string, string>), ...(before && { before }) })}`),
      race: (id) => api.get<RaceDetails>(`races/${id}`),
      series: () => api.get<SeriesLine[]>("me/series"),
      board: (track) => api.get<Leaderboard>(`leaderboards${track ? `?track=${track}` : ""}`),
      archives: () => api.get<ArchiveLine[]>("me/archives"),
    },
    actions,
  );
  const notice = new Notice(root);
  const input = new BrowserInput(renderer.renderer.domElement, settings.steering, hud.weaponPads, hud.steerPads);

  const detailNow = (): Detail => (settings.quality === "auto" ? eased : settings.quality);
  const simpleNow = (): boolean => detailNow() === "simple";

  /** Ближе или дальше в виде сзади. Записываем, когда игрок остановился. */
  let zoomTimer = 0;
  const zoom = (steps: number): void => {
    if (settings.camera !== "chase") return;
    const before = settings.distance;
    settings.distance = snapDistance(before + steps * DISTANCE_RANGE.step);
    hud.say(`Відстань ${distanceText(settings.distance)}`, 1);
    if (settings.distance === before) return;
    stage?.view.setReach(settings.distance);
    window.clearTimeout(zoomTimer);
    zoomTimer = window.setTimeout(refresh, ZOOM_REST_MS);
  };

  /** Что показать в панели профиля: два прогресса рядом и где живёт открытый. */
  const accountView = (): AccountView => {
    const local = settings.server || settings.free ? new Profile(store) : profile;
    const gist = ({ credits, races, cars }: ProfileData) => ({ name: "", credits, races, cars: Object.keys(cars).length });
    const kept = sync ? sync.profile.data : desk.kept;
    return {
      name: desk.account?.name ?? null,
      kept: !online() ? "device" : (sync?.state ?? "waiting"),
      savedAt: sync?.savedAt ?? null,
      device: { ...gist(local.data), at: local.savedAt },
      server: kept && gist(kept),
      inTelegram: desk.launch !== null,
      telegramReady: desk.telegramReady === true,
      loginReady: desk.loginReady,
      linked: desk.account?.telegram === true,
      hasGuest: desk.hasGuest,
      code: shownCode,
      choice: linkChoice,
    };
  };

  /** Привести экран в соответствие с настройками и местом, где сейчас игрок. */
  function refresh(): void {
    roomSheet.features = desk.features;
    menu.sync(profile, viewed, mode, duels.challenge, { features: desk.features, known: desk.account !== null, asking: desk.asking, rating: desk.rating, series: desk.series });
    hud.sync(settings, simpleNow());
    const { front: ahead, rear: behind } = (riding()?.player.fighter ?? profile.setup).loadout;
    sheet.sync(settings, online() ? (desk.account?.name ?? "") : "Гість", [MODULE_NAME[ahead.kind].toLowerCase(), MODULE_NAME[behind.kind].toLowerCase()], !withMouse);
    controls.sync(settings);
    // Итоги, которые игрок не досмотрел, встречают его в меню.
    const missed = session.place === "home" && !loading && !settingsOpen && !accountOpen && !records.open && !table.busy ? profile.unseenCup : null;
    if (missed && !cups.open) {
      jot({ opened: "missed", id: missed.id });
      cups.final(missed);
    }
    else cups.sync();
    // О новых клавишах рассказываем один раз и только тому, у кого есть клавиатура.
    // На телефоне так же один раз спрашиваем, чем рулить.
    const free = session.place === "home" && !cups.open && !loading && !table.busy && !controlsOpen;
    const news = !free ? null : settings.keysNews && withMouse ? "keys" : settings.steerNews && !withMouse ? "steer" : null;
    controls.show(news !== null || (controlsOpen && (settingsOpen || session.paused)), news);
    cameraSheet.sync(settings, simpleNow());
    const previewing = cameraOpen && (settingsOpen || session.paused);
    cameraSheet.show(previewing);
    root.classList.toggle("previewing", previewing);
    if (stage) {
      stage.view.dynamic = settings.dynamic;
      stage.view.covered = previewing ? cameraSheet.share : 0;
    }
    input.keymap = mapOf(settings.keys);
    input.mode = settings.steering;
    input.stick.feel = settings.feel;
    sheet.show(session, settingsOpen, table.race !== null, table.race?.last ? LAST_STAKES : left() ? book.stakes : null);
    if (table.room) keepInvite({ kind: "room", id: table.room.code });

    accountSheet.sync(accountView());
    accountSheet.show(accountOpen && session.place !== "race");
    const { paint, livery, front, rear } = profile.data;
    // Выбранный в гараже модуль видно на машине, даже если он ещё не куплен.
    const { picked, shown } = menu.garage;
    const tried = session.place === "garage" && shown === "weapons" ? picked : null;
    garage.setCar({
      car: viewed,
      color: paintOf(paint).color,
      design: livery,
      front: tried && isFront(tried) ? tried : front,
      trap: tried && !isFront(tried) ? tried : rear,
    });
    renderer.setDetail(detailNow());
    const { right, bottom } = menu.insets(session.place);
    renderer.setInsets(right, bottom);
    covered = { right: right / window.innerWidth, bottom: bottom / window.innerHeight };
    prepare();
    saveSettings(settings);
  }

  const loop = new FixedStepLoop(() => {
    const race = riding();
    if (!stage || !race) return;
    const { match, view: scene } = stage;
    // Снимок сервера меняет и прошлый такт, поэтому сначала он.
    table.race?.settle();
    prev = carsNow(race);
    input.read(commands);
    if (table.race) table.race.step(session.running && !away ? commands : null);
    else if (trial) {
      const before = trial.record;
      trial.step(commands);
      if (trial instanceof DriftLesson) {
        if (trial.restarted) {
          prev = carsNow(trial.race);
          scene.reset();
        }
      } else if (!before && trial.record) finishTrial(trial);
    } else {
      run?.tape.push(commands);
      match.step(commands);
      if (run && match.player.race.finish !== null) {
        void sync?.finish(run.ticket, run.tape.encode());
        run = null;
      }
    }
    const { sim, player } = race;
    sim.racers.forEach((racer, i) => {
      // Машину переставили: не тянуть кадр через полтрассы.
      if (racer.events.some((e) => e.type === "return")) prev[i] = cloneCar(racer.car);
    });
    if (player.events.some((e) => e.type === "return")) {
      scene.debug.clear();
      scene.snapCamera();
    }
    scene.debug.record(player.car);
    scene.debug.drawField(sim);
    if (settings.debug && !trial) journal.step(sim);
    // В испытании заряды ни к чему, о них и не говорим.
    const news = trial ? player.events.filter((e) => e.type !== "strip" && e.type !== "charge") : player.events;
    countShots(shots, player.id, player.events, sim.events);
    countFeats(feats, player.id, player.events, sim.events);
    hud.onEvents(news);
    for (const e of sim.events) if (e.type === "crate" && e.how === "rocket" && e.by === player.id) hud.fly(scene.spot(e.x, e.y, 1));
    scene.onEvents(sim.events);
    audio.onEvents(news, sim.events, player.car);
  });

  // Браузеры разрешают звук только в ответ на действие игрока. Какое именно
  // событие подойдёт, зависит от браузера, поэтому слушаем все.
  for (const type of ["pointerdown", "pointerup", "touchend", "keydown"]) {
    window.addEventListener(type, () => audio.unlock());
  }

  window.addEventListener("keydown", (e) => {
    if (typing(e) || chord(e) || loading) return;
    const { place } = session;
    // На кнопке меню Enter уже нажимает саму кнопку: второе действие поверх неё не нужно.
    const focused = document.activeElement?.closest("button, summary");
    const enter = e.code === "Enter" && (!focused || focused.closest(".race-hud") !== null);
    const drives = place === "race" && input.active;
    const pressed = drives ? actionOf(mapOf(settings.keys), e.code) : null;
    // Дистанцию меняют и удерживая клавишу.
    if (pressed === "closer") zoom(-1);
    if (pressed === "farther") zoom(1);
    if (e.repeat) return;
    if (controls.open && e.code === PAUSE_KEY) return actions.closeControls();
    if (cameraOpen && e.code === PAUSE_KEY) return actions.closeCamera();
    // Клавиша, которую игрок отдал машине, больше ничего не делает.
    const action = place === "race" ? actionOf(mapOf(settings.keys), e.code) : null;
    if (e.code === "KeyM" && !action) actions.toggleSound();
    if (place === "race") {
      // Итоги кубка закрывает только сам игрок: Enter и тормоз новую серию не начинают.
      if (cups.open) {
        if (e.code === "Escape") cups.close();
        return;
      }
      if (e.code === PAUSE_KEY) {
        if (session.paused) actions.resume();
        else actions.pause();
      }
      if (action === "camera") actions.nextCamera();
      if (e.code === "KeyF" && !action) actions.toggleDebug();
      if (e.code === "KeyT" && !action) actions.restart();
      if (enter) {
        if (session.paused) actions.resume();
        else if (table.race) {
          if (watching) actions.watchNext();
          else roomSheet.confirm();
        }
        else if (trial) duelResults.press();
        else results.press();
      }
      return;
    }
    if (e.code === "Escape" && !records.open) {
      if (accountOpen) account.closeAccount();
      else if (settingsOpen) actions.close();
      else if (place === "garage") actions.home();
    }
    if (records.open) {
      if (e.code === "Escape") records.close();
      return;
    }
    if (cups.open) {
      if (e.code === "Escape") cups.close();
      return;
    }
    if (settingsOpen || accountOpen || controls.open) return;
    if (table.busy) {
      if (enter) roomSheet.confirm();
      return;
    }
    if (e.code === "KeyX" && place === "garage") actions.pickModule(profile.data.rear === "oil" ? "mine" : "oil");
    if (e.code === "KeyG" && place === "home") actions.garage();
    if (enter) actions.race();
  });

  // Колесо вверх приближает. Ctrl с колесом — масштаб страницы, его не трогаем.
  window.addEventListener(
    "wheel",
    (e) => {
      if (e.ctrlKey || session.place !== "race" || !input.active || e.deltaY === 0) return;
      e.preventDefault();
      wheel += Math.max(-1, Math.min(1, e.deltaY / WHEEL_NOTCH));
      const steps = Math.trunc(wheel);
      wheel -= steps;
      if (steps !== 0) zoom(steps);
    },
    { passive: false },
  );
  let wheel = 0;

  // Машину в гараже можно повернуть пальцем или мышью.
  const canvas = renderer.renderer.domElement;
  let dragFrom: number | null = null;
  canvas.addEventListener("pointerdown", (e) => {
    if (session.place !== "race") dragFrom = e.clientX;
  });
  window.addEventListener("pointermove", (e) => {
    if (dragFrom === null) return;
    garage.drag(e.clientX - dragFrom);
    dragFrom = e.clientX;
  });
  for (const type of ["pointerup", "pointercancel", "blur"]) window.addEventListener(type, () => (dragFrom = null));

  window.addEventListener("blur", () => (away = true));
  for (const type of ["focus", "pointerdown", "keydown"]) window.addEventListener(type, () => (away = false), true);

  const measure = (): void => {
    session.setTall(window.innerHeight > window.innerWidth, live());
    if (!session.running) input.clear();
    renderer.resize();
    refresh();
  };
  window.addEventListener("resize", measure);

  const fps = new FpsCounter();
  let last = performance.now();
  document.addEventListener("visibilitychange", () => {
    // После возврата из фона сбрасываем накопленное время и ввод, заезд ждёт на паузе.
    input.clear();
    loop.reset();
    last = performance.now();
    if (document.hidden) {
      settleStage();
      if (session.place === "race") actions.pause();
      audio.pause();
    } else audio.unlock();
  });

  window.addEventListener("pagehide", settleStage);

  measure();
  go("home");
  garage.snap();
  const invite = inviteFrom(location.search, desk.launch?.start);
  const login = new URLSearchParams(location.search).get("login");
  if (login) history.replaceState(null, "", withoutLogin(location.href));
  void (async () => {
    if (login === "failed") notice.say("Telegram не підтвердив вхід. Спробуй ще раз у «Профілі»", "bad");
    else if (login) await moveTo(() => desk.useTicket(login), "Вхід через Telegram: тут той самий профіль");
    else if (settings.server || desk.launch) {
      await connect();
      openProfile();
    }
    if (invite?.kind === "duel") await openChallenge(invite.id);
    if (invite?.kind === "room") await enterRoom({ to: "code", code: invite.id });
  })();

  /** Связь в сетевой гонке: время пути, ожидание соперников, обрыв, последние секунды. */
  function showNet(race: NonNullable<typeof table.race>): void {
    hud.setNet(table.online ? table.delay : null);
    const riding = race.player.race.finish === null;
    const { limit } = table;
    if (!table.online) hud.say("Зв'язок пропав. Повертаємось…", 0.3, "warn");
    else if (race.stats.snapshots === 0) hud.say("Чекаємо, поки завантажаться всі…", 0.3);
    else if (race.substituted && riding) hud.say("Машину веде автопілот", 0.3);
    else if (limit !== null && riding) hud.say(`Ти останній. На фініш ${Math.ceil(limit)} с`, 0.3, "warn");
    else if (watching && !riding) hud.say(`Дивишся: ${race.watchedName}. Enter: наступний, пауза: підсумки`, 0.3);
  }

  const screen: ScreenView = {
    boxOf: (car) => stage?.view.boxOf(car) ?? null,
    spot: (x, y, h) => stage?.view.spot(x, y, h) ?? null,
  };

  function frame(now: number): void {
    const seconds = Math.min(0.25, Math.max(0, now - last) / 1000);
    last = now;
    const race = riding();
    if (session.place === "race" && stage && race) {
      const { match, view: scene } = stage;
      session.tick(seconds);
      const net = table.race;
      // Сетевую гонку пауза и поворот телефона не останавливают.
      const bots = net === null && trial === null;
      // Этап кубка: доехали не все, а игроку уже нужен итог. Кадр замирает, гонка досчитывается без картинки.
      const counting = bots && !session.paused && book.counting(match);
      if (counting) sinceFinish += seconds;
      const rushing = counting && sinceFinish > CUP_LIVE_SECONDS;
      if (rushing) match.conclude(CONCLUDE_MS);
      const still = bots && (rushing || book.outcome?.retired === true || book.final);
      const running = (session.running && !still) || net !== null;
      const alpha = running ? loop.advance(seconds * (net?.rate ?? 1)) : 1;
      net?.ease(seconds, alpha);
      const ghostAt = trial?.ghostAt(alpha) ?? null;
      if (scene.ghost) scene.ghost.pose = ghostAt;
      const frozen = rushing || (still && !book.outcome?.retired);
      scene.update(running || frozen ? prev : carsNow(race), frozen ? 0 : alpha, running ? seconds : 0, net?.nudges);
      renderer.draw(scene);
      hud.frame(race, running ? seconds : 0, session.resume, screen, ghostAt);
      if (running) audio.frame(race, seconds);
      const calm = !session.paused && !session.tall && !loading;
      if (net) showNet(net);
      if (net) {
        // Тот, за кем смотрели, доехал: к следующему, а если все дома — к итогам.
        if (watching && (table.room?.result || (net.watched.race.finish !== null && !net.watchNext()))) watching = false;
        roomSheet.frame(table, shots, feats, seconds, calm, true, watching);
      }
      else if (trial instanceof DriftLesson) hud.say(trial.word.text, 0.2, trial.word.tone);
      else if (trial) duelResults.frame(duel, seconds, calm);
      else {
        if (rushing) hud.say("Визначаємо місця…", 0.4);
        book.watch(match);
        const { outcome } = book;
        const record = outcome?.cup?.record;
        if (record && !cups.open) {
          jot({ saved: record.id, opened: "final" });
          cups.final(record, outcome);
        }
        if (!offered && session.running && left() && match.toFinish > NEARLY_HOME) {
          offered = true;
          actions.pause();
        }
        results.frame(match, outcome, shots, feats, seconds, calm && !record);
      }
      hud.drawStick(input.stick.state);
      const summary = cups.open || results.open || duelResults.open || roomSheet.open;
      hud.show(!summary && !session.tall);
      input.active = calm && !summary;
      if (session.running && settings.quality === "auto" && !simpleNow() && watch.tick(seconds)) {
        // Сначала уходят обломки и свечение, и только если не помогло, падает разрешение.
        eased = eased === "full" ? "lean" : "simple";
        watch.reset();
        hud.say(eased === "lean" ? "Менше ефектів" : "Графіку спрощено");
        refresh();
      }
      if (fps.tick(seconds)) {
        stage.view.guard = hud.guard();
        if (settings.debug) hud.slow(race, fps, renderer.renderer.info.render.calls);
      }
    } else {
      input.active = false;
      results.hide();
      duelResults.hide();
      roomSheet.frame(table, shots, feats, seconds, !loading && !settingsOpen && !accountOpen && !records.open, false, false);
      if (cameraOpen && stage) {
        stage.view.staged = false;
        const { match, view: scene } = stage;
        scene.update(carsNow(match), 1, 0);
        renderer.draw(scene);
      } else if (pose() && stage) {
        stage.view.update(carsNow(stage.match), 1, seconds);
        renderer.draw(stage.view);
      } else {
        garage.update(seconds);
        renderer.draw(garage);
      }
    }
    requestAnimationFrame(frame);
  }
  requestAnimationFrame(frame);

  // Трассу собираем после первого кадра меню: игрок уже видит машину. Карты
  // остальных трасс догружаем следом, без сети они просто не покажутся.
  setTimeout(() => {
    mount(nextTrack())
      .catch(() => undefined)
      .then(() => Promise.allSettled(TRACKS.map((t) => shelf.get(t.id))))
      .then(refresh);
  }, 60);
}

/** Дать браузеру нарисовать шторку, прежде чем занять его сборкой трассы. */
const painted = () => new Promise<void>((done) => requestAnimationFrame(() => setTimeout(done, 0)));

/** Билет входа в адресе одноразовый: после обмена ему там делать нечего. */
function withoutLogin(href: string): string {
  const url = new URL(href);
  url.searchParams.delete("login");
  return url.href;
}

const shotOf = (tab: GarageTab) => (tab === "weapons" ? "front" : "car");
