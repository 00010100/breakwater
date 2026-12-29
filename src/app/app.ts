import { GameAudio } from "../game/audio/sound";
import { type CarId, carOf } from "../game/content/cars";
import { PRICES } from "../game/content/economy";
import { type LiveryId, type PaintId, paintOf } from "../game/content/paints";
import { RIVALS } from "../game/content/rivals";
import { type TrackId, trackInfo, TRACKS } from "../game/content/tracks";
import type { PartId } from "../game/content/upgrades";
import { isFront, type ModuleId } from "../game/content/weapons";
import { LAPS, Match } from "../game/match";
import { nextCamera } from "../game/render/camera";
import type { RaceView } from "../game/render/raceView";
import { GameRenderer } from "../game/render/scene";
import { buildWorld } from "../game/render/worlds";
import { FixedStepLoop } from "../game/sim/loop";
import { cloneCar } from "../game/sim/sim";
import type { CarState } from "../game/sim/types";
import { createCommands } from "../game/sim/types";
import { InputTape } from "../online/inputs";
import { applyOp, type Op } from "../online/ops";
import type { LinkChoice, LinkCode, RaceTicket } from "../online/protocol";
import { FpsCounter } from "./fps";
import { AccountDesk } from "./online/account";
import { Api, type ApiError, refusalText } from "./online/api";
import { ServerSync } from "./online/sync";
import { BrowserInput, typing } from "./platform/input";
import { browserStore } from "./platform/storage";
import { telegramLaunch } from "./platform/telegram";
import { Profile } from "./profile";
import { FrameWatch } from "./quality";
import { RaceBook } from "./raceBook";
import { type Place, Session } from "./session";
import { loadSettings, type Quality, saveSettings } from "./settings";
import { TrackShelf } from "./tracks";
import { type AccountActions, AccountSheet } from "./ui/account";
import { carBeside, type GarageTab } from "./ui/garage";
import type { Mode } from "./ui/home";
import { Hud } from "./ui/hud";
import { Menu, type MenuActions } from "./ui/menu";
import { Notice } from "./ui/notice";
import { Results } from "./ui/results";
import { CAMERA_NAME, Sheet } from "./ui/sheet";

const QUALITIES: readonly Quality[] = ["auto", "simple", "full"];
/** Столько первых заездов идут с подсказкой по кнопкам. */
const TEACH_RACES = 2;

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
  /** Заезд, который проверит сервер: билет и запись нажатий. */
  let run: { ticket: RaceTicket; tape: InputTape } | null = null;
  const session = new Session();
  const shelf = new TrackShelf();
  const book = new RaceBook();
  const renderer = new GameRenderer(root);
  const { garage } = renderer;
  const audio = new GameAudio(!settings.sound);
  const commands = createCommands();
  const watch = new FrameWatch();
  /** Собранный заезд: трасса, машины и сцена. */
  let stage: { track: TrackId; match: Match; view: RaceView } | null = null;
  /** Трасса, которую просили последней: её сцена и останется. */
  let wanted: TrackId = "";
  let mounting: Promise<void> | null = null;
  /** Ждём трассу под шторкой: кнопки и клавиши не работают. */
  let loading = false;
  /** Начатый кубок зовёт продолжить. */
  let mode: Mode = profile.cupRace > 0 ? "cup" : "single";
  /** Машина на подиуме. Может быть ещё не куплена. */
  let viewed: CarId = profile.data.car;
  let prev: CarState[] = [];
  /** Настройки открыты из меню. */
  let settingsOpen = false;
  let accountOpen = false;
  let linkCode: string | null = null;
  let linkChoice: (LinkChoice & { code: string }) | null = null;
  /** Автоматика уже упростила графику. */
  let slow = false;

  const carsNow = (match: Match) => match.sim.racers.map((r) => cloneCar(r.car));
  const live = () => stage !== null && stage.match.sim.countdown === 0 && stage.match.player.race.finish === null;
  const nextTrack = (): TrackId => (mode === "cup" ? profile.cupTrack : profile.data.track);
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
      stage?.match.sim.dispose();
      stage = { track, match, view };
      match.choosePaint(profile.data.paint);
      view.dress(profile.data.livery);
      view.debug.group.visible = settings.debug;
      hud.bind(match);
      prev = carsNow(match);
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

  const go = (place: Place): void => {
    session.go(place);
    settingsOpen = false;
    accountOpen = false;
    root.dataset.place = place;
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

  /** Новый заезд на уже собранной трассе. ticket — билет сервера: зерно и право на награду. */
  const begin = (ticket: RaceTicket | null): void => {
    if (!stage) return;
    const { track, match, view } = stage;
    match.choosePaint(profile.data.paint);
    match.equip(profile.setup);
    match.restart(ticket?.seed);
    run = ticket && { ticket, tape: new InputTape() };
    view.dress(profile.data.livery);
    view.reset();
    prev = carsNow(match);
    book.open(profile, mode, track, online() && !ticket);
    input.clear();
    loop.reset();
    watch.reset();
    hud.reset(settings.races < TEACH_RACES, profile.setup.loadout);
    settings.races += 1;
    go("race");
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
      ticket = await sync.ticket(mode === "cup" ? null : track);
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

  const startRace = async (): Promise<void> => {
    if (loading) return;
    // Итог кубка закрывается до того, как спросим следующую трассу.
    book.leave();
    const track = nextTrack();
    if (stage?.track !== track || wanted !== track) {
      try {
        await behindVeil(`Готуємо трасу «${trackInfo(track).name}»…`, () => mount(track));
      } catch (error) {
        console.error(error);
        notice.say("Не вдалося завантажити трасу. Перевір інтернет і спробуй ще раз.", "bad");
        go("home");
        return;
      }
    }
    await race();
  };

  /** Покупка: звук и ответ, если денег не хватило. */
  const buy = (price: number | null, done: () => boolean, name: string): boolean => {
    if (price === null) return false;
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
    mode = profile.cupRace > 0 ? "cup" : "single";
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
    sync?.profile.settleCup();
    refresh();
  };

  /** Войти на сервер. Не вышло — игра идёт дальше с прогрессом браузера. */
  const connect = async (): Promise<boolean> => {
    try {
      sync = new ServerSync(api, store, await behindVeil("З'єднуємося з сервером…", () => desk.enter()), onServer);
      if (desk.launch && desk.telegramReady) settings.server = true;
      void sync.deliver();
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

  const account: AccountActions = {
    toggleServer(): void {
      void ask(async () => {
        if (!settings.server && !sync && !(await connect())) return;
        settings.server = !settings.server;
        settings.free = false;
        openProfile();
      });
    },
    rename: (name) =>
      void ask(async () => {
        await desk.rename(name);
        notice.say("Ім'я збережено", "good");
      }),
    askCode: () =>
      void ask(async () => {
        const { code, seconds } = await api.post<LinkCode>("link");
        linkCode = code;
        void waitForLink(code, seconds);
      }),
    lookCode: (code) => void ask(async () => void (linkChoice = { code, ...(await api.post<LinkChoice>("link/look", { code })) })),
    confirmLink: (keep) =>
      void ask(async () => {
        if (!linkChoice) return;
        await api.post("link/confirm", { code: linkChoice.code, keep });
        linkChoice = null;
        if (await connect()) openProfile();
        notice.say("Готово: тепер профіль один", "good");
      }),
    closeAccount(): void {
      accountOpen = false;
      linkCode = null;
      linkChoice = null;
      refresh();
    },
  };

  /** Пока код на экране, спрашиваем сервер, не ввели ли его в Telegram. */
  const waitForLink = async (code: string, seconds: number): Promise<void> => {
    const until = performance.now() + seconds * 1000;
    while (linkCode === code && performance.now() < until) {
      await new Promise((done) => setTimeout(done, 3000));
      const me = await desk.enter().catch(() => null);
      if (linkCode !== code || !me?.account.telegram) continue;
      linkCode = null;
      sync = new ServerSync(api, store, me, onServer);
      openProfile();
      notice.say("Telegram прив'язано", "good");
      return;
    }
    if (linkCode === code) linkCode = null;
    refresh();
  };

  const actions = {
    race: () => void startRace(),
    onward: () => {
      const cup = mode === "cup";
      book.leave();
      if (cup && profile.cupRace === 0) go("home");
      else void startRace();
    },
    restart: () => {
      // Гонку кубка после финиша не переигрывают.
      if (stage && !book.final && !loading) void race();
    },
    home: () => go("home"),
    garage: () => {
      const from = session.place;
      go("garage");
      if (from === "race") garage.snap();
    },
    chooseMode(next: Mode): void {
      mode = next;
      refresh();
    },
    stepTrack(by: number): void {
      const at = TRACKS.findIndex((t) => t.id === profile.data.track);
      act({ type: "chooseTrack", track: TRACKS[(at + by + TRACKS.length) % TRACKS.length].id });
      refresh();
    },
    dropCup(): void {
      act({ type: "dropCup" });
      refresh();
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
      if (loading || stage?.match.player.race.finish !== null) return;
      session.pause();
      input.clear();
      audio.idle();
      refresh();
    },
    resume(): void {
      session.unpause(live());
      input.clear();
      loop.reset();
      refresh();
    },
    toggleSound(): void {
      settings.sound = !settings.sound;
      audio.setMuted(!settings.sound);
      refresh();
    },
    toggleSteering(): void {
      settings.steering = settings.steering === "buttons" ? "drag" : "buttons";
      input.clear();
      input.mode = settings.steering;
      refresh();
    },
    nextCamera(): void {
      settings.camera = nextCamera(settings.camera);
      stage?.view.setCameraMode(settings.camera);
      hud.say(`Камера: ${CAMERA_NAME[settings.camera]}`, 1.6);
      refresh();
    },
    nextQuality(): void {
      settings.quality = QUALITIES[(QUALITIES.indexOf(settings.quality) + 1) % QUALITIES.length];
      slow = false;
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
  const menu = new Menu(root, LAPS, shelf, actions);
  const sheet = new Sheet(root, actions);
  const accountSheet = new AccountSheet(root, account);
  const notice = new Notice(root);
  const input = new BrowserInput(renderer.renderer.domElement, settings.steering, hud.weaponPads, hud.steerPads);

  /** Привести экран в соответствие с настройками и местом, где сейчас игрок. */
  function refresh(): void {
    menu.sync(profile, viewed, mode);
    hud.sync(settings);
    sheet.sync(settings, online() ? (desk.account?.name ?? "") : "Гість");
    sheet.show(session, settingsOpen);
    accountSheet.sync({
      name: desk.account?.name ?? null,
      server: online(),
      inTelegram: desk.launch !== null,
      telegramReady: desk.telegramReady === true,
      linked: desk.account?.telegram === true,
      code: linkCode,
      choice: linkChoice,
    });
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
    renderer.setSimple(settings.quality === "simple" || (settings.quality === "auto" && slow));
    const { right, bottom } = menu.insets(session.place);
    renderer.setInsets(right, bottom);
    saveSettings(settings);
  }

  const loop = new FixedStepLoop(() => {
    if (!stage) return;
    const { match, view: scene } = stage;
    prev = carsNow(match);
    input.read(commands);
    run?.tape.push(commands);
    match.step(commands);
    if (run && match.player.race.finish !== null) {
      void sync?.finish(run.ticket, run.tape.encode());
      run = null;
    }
    match.sim.racers.forEach((racer, i) => {
      // Машину переставили: не тянуть кадр через полтрассы.
      if (racer.events.some((e) => e.type === "return")) prev[i] = cloneCar(racer.car);
    });
    const { player } = match;
    if (player.events.some((e) => e.type === "return")) {
      scene.debug.clear();
      scene.snapCamera();
    }
    scene.debug.record(player.car);
    hud.onEvents(player.events);
    scene.onEvents(match.sim.events);
    audio.onEvents(player.events, match.sim.events, player.car);
  });

  // Браузеры разрешают звук только в ответ на действие игрока. Какое именно
  // событие подойдёт, зависит от браузера, поэтому слушаем все.
  for (const type of ["pointerdown", "pointerup", "touchend", "keydown"]) {
    window.addEventListener(type, () => audio.unlock());
  }

  window.addEventListener("keydown", (e) => {
    if (e.repeat || typing(e)) return;
    if (loading) return;
    const { place } = session;
    if (e.code === "KeyM") actions.toggleSound();
    if (place === "race") {
      if (e.code === "Escape") {
        if (session.paused) actions.resume();
        else actions.pause();
      }
      if (e.code === "KeyC") actions.nextCamera();
      if (e.code === "KeyF") actions.toggleDebug();
      if (e.code === "KeyT") actions.restart();
      if (e.code === "Enter") {
        if (session.paused) actions.resume();
        else results.press();
      }
      return;
    }
    if (e.code === "Escape") {
      if (accountOpen) account.closeAccount();
      else if (settingsOpen) actions.close();
      else if (place === "garage") actions.home();
    }
    if (settingsOpen || accountOpen) return;
    if (e.code === "KeyX" && place === "garage") actions.pickModule(profile.data.rear === "oil" ? "mine" : "oil");
    if (e.code === "KeyG" && place === "home") actions.garage();
    // На кнопке Enter уже нажимает саму кнопку.
    if (e.code === "Enter" && !(document.activeElement instanceof HTMLButtonElement)) actions.race();
  });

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
      if (session.place === "race") actions.pause();
      audio.pause();
    } else audio.unlock();
  });

  measure();
  go("home");
  garage.snap();
  if (settings.server || desk.launch) void connect().then(openProfile);

  function frame(now: number): void {
    const seconds = Math.min(0.25, Math.max(0, now - last) / 1000);
    last = now;
    if (session.place === "race" && stage) {
      const { match, view: scene } = stage;
      session.tick(seconds);
      const alpha = session.running ? loop.advance(seconds) : 1;
      scene.update(session.running ? prev : carsNow(match), alpha, session.running ? seconds : 0);
      renderer.draw(scene);
      hud.frame(match, session.running ? seconds : 0, session.resume);
      if (session.running) audio.frame(match, seconds);
      book.watch(match);
      results.frame(match, book.outcome, seconds, !session.paused && !session.tall && !loading);
      hud.show(!results.open && !session.tall);
      if (session.running && settings.quality === "auto" && !slow && watch.tick(seconds)) {
        slow = true;
        hud.say("Графіку спрощено");
        refresh();
      }
      if (fps.tick(seconds) && settings.debug) hud.slow(match, fps, renderer.renderer.info.render.calls);
    } else {
      results.hide();
      garage.update(seconds);
      renderer.draw(garage);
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

const shotOf = (tab: GarageTab) => (tab === "weapons" ? "front" : "car");
