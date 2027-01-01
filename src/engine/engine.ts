import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { z } from 'zod';
import type { EnginePlugin } from '../plugin-api/index.ts';
import { systemClock, type Clock } from '../plugins/schedules/engine.ts';
import { isPreview, ProblemError, STUDIO, StudioDid, toProblem, type Params, type Result } from '../protocol/index.ts';
import { filesFolder, studioFolder } from '../system/data-folder.ts';
import { explained } from '../system/problems.ts';
import type { AgentAdapter } from './agents/agent.ts';
import { BranchRecords } from './branch-records.ts';
import { BranchNews } from './branch-news.ts';
import { Chats } from './chats.ts';
import { Files } from './files.ts';
import type { Copies } from './copies.ts';
import { addProject, lookAtProject, purgeProjects, removeProject, restoreProject, updateProject } from './projects.ts';
import { forgetAddress, forgetAllowed, openRepository, refreshUntrusted, trustRepository, updateRepository } from './repositories.ts';
import { Moves } from './moves.ts';
import { OutsidePlugins } from './outside-plugins.ts';
import { fetchPlugin as fetchWithGit, type FetchPlugin } from './plugin-git.ts';
import { PluginAccounts, type AskToken } from './plugin-accounts.ts';
import { PluginKeys } from './plugin-keys.ts';
import { askToken } from './plugin-net.ts';
import { Plugins } from './plugins.ts';
import { Previews } from './previews.ts';
import { Queue } from './queue.ts';
import { FarBrowser } from './remote/browser.ts';
import { listFolders, makeFolder } from './remote/folders.ts';
import { Remote } from './remote/remote.ts';
import { FarPanels } from './remote/panels.ts';
import type { Memory } from './remote/tailscale.ts';
import { PlayedWay, type Way } from './remote/way.ts';
import { logFault } from './log.ts';
import { EngineServer, type Window } from './server.ts';
import { Store } from './store.ts';
import { resetSafeguards, safeguards, setSafeguard } from './safeguards.ts';
import { Specialists } from './specialists.ts';
import { play } from './stage.ts';
import { Studio } from './studio.ts';
import { Summaries } from './summaries.ts';

/** How often it looks again for an agent that has a problem, in milliseconds. */
const AGENT_CHECK = 5000;
/** How often it looks which chats go on by themselves after a limit, in milliseconds. */
const GO_ON_CHECK = 2000;
/** How often removed chats are looked through, in milliseconds. */
const PURGE_CHECK = 60 * 60 * 1000;
/** How often it looks whether the disk is nearly full, in milliseconds. */
const ROOM_CHECK = 60 * 1000;

/** Not a name that a window gives. */
const SIGN_IN = '!sign-in';

export interface EngineOptions {
  /** Holds the database. */
  folder: string;
  socketPath: string;
  /** What a window has to say first. */
  key: string;
  /** Tells engines of different versions apart. */
  build: string;
  agents: AgentAdapter[];
  plugins?: EnginePlugin[];
  /** Gets a plugin from a git address. */
  fetchPlugin?: FetchPlugin;
  copies?: Copies | ((store: Store, queue: Queue, kept: string) => Copies);
  /** By which it is time for a summary. */
  clock?: Pick<Clock, 'now' | 'zone'>;
  /** Asks where the tokens of an account come from. */
  askToken?: AskToken;
  /** How other devices come to this engine. Without it only this computer does. */
  way?: (memory: Memory) => Way;
  /** The web client for them, as it was built. */
  web?: string;
  /** What Puffin adds to the folder of each plugin, for their panels on those devices. */
  kit?: (path: string) => Buffer | undefined;
  /** Opens the app on this computer. Without it nobody from afar can. */
  openApp?: () => Promise<void>;
  /** How long it stays when no window is open and nothing runs, in milliseconds. */
  idleTime?: number;
  /** The fake agent can put states of specialists on the screen: see `stage.ts`. */
  hasStage?: boolean;
  /** The database turned out to be damaged. The next engine tells the user. */
  onDamaged?: () => void;
  /** Called once, when it is idle, or when an app of another version waits and no agent is working. */
  onDone: () => void;
}

const cannotOpen = () => Promise.reject(new ProblemError('only-there', 'This Puffin runs from its source, so only who sits at that computer can open it.', 'Open it there. This goes on by itself after that.'));

export async function startEngine({ folder, socketPath, key, build, agents, hasStage = false, plugins: builtIn = [], fetchPlugin = (source, place) => fetchWithGit(source, place), askToken: askTokens = askToken, copies, clock: wall = systemClock, way = () => new PlayedWay(folder), web = join(folder, 'web'), kit = () => undefined, openApp = cannotOpen, idleTime = 10_000, onDamaged = () => {}, onDone }: EngineOptions) {
  const store = new Store(folder);
  const queue = new Queue();
  const kept = join(folder, 'kept');
  const files = new Files(store, filesFolder(folder));
  const chats = new Chats(store, typeof copies === 'function' ? copies(store, queue, kept) : copies, queue, files);
  const moves = new Moves(store, queue, kept);
  await moves.start();
  await chats.start(agents);
  const keys = new PluginKeys(join(folder, 'plugin-keys.json'));
  const accounts = new PluginAccounts(join(folder, 'plugin-accounts.json'), askTokens);
  const plugins = new Plugins(store, chats, moves, builtIn, kept, keys, accounts, agents, (asks) => server.tell({ type: 'plugin-asks', asks }));
  queue.onDone = plugins.acted;
  chats.onSignedIn = plugins.signedIn;
  chats.onOther = plugins.withOther;
  chats.pullOf = plugins.pullOf;
  chats.pullsOf = plugins.pullsOf;
  plugins.start();
  purgeProjects(store);
  const reserved = builtIn.map(({ manifest: { id, name } }) => ({ id, name }));
  const outside = new OutsidePlugins(store, plugins, join(folder, 'plugins'), fetchPlugin, reserved);
  const contracts = Object.fromEntries(builtIn.map(({ manifest, contract }) => [manifest.id, contract]));
  const studio: Studio = new Studio(store, (place) => chats.folderOf(place), outside, studioFolder(folder), reserved, contracts, () => previews);
  const previews: Previews = new Previews(store, join(folder, 'previews'), { read: (chatId) => studio.read(chatId), contracts });
  await previews.start();
  await files.purge().catch((error: unknown) => logFault('deleting files that were not sent', error));
  chats.toolsFor = (chatId, turn) => [...plugins.tools(chatId, turn), ...studio.toolsFor(chatId, turn)];
  chats.notesFor = (chat) => studio.notesFor(chat);
  await outside.start();
  for (const all of [keys, accounts]) all.keepOnly(plugins.list().map(({ id }) => id));

  const summaries = new Summaries(store, wall);
  const specialists = new Specialists(store);
  specialists.plugins = () => plugins.outsideOn().map(({ manifest }) => manifest);
  const farPanels = new FarPanels({ allowed: (id, hash) => plugins.filesAfar(id, hash), kit, closed: (panelId) => plugins.asks.closed(panelId) });
  plugins.onChange = () => {
    specialists.tell();
    farPanels.check();
  };
  chats.specialists = specialists;
  if (hasStage) chats.play = play;

  const branches: BranchNews = new BranchNews({ load: (chatId, looks) => chats.loadBranches(chatId, looks), tell: (chatId) => server.tell({ type: 'branches', chatId }), hasWindows: () => server.hasWindows() });
  const branchRecords: BranchRecords = new BranchRecords(store, () => server.hasWindows());
  plugins.whenActed(branches.acted);
  plugins.whenActed(branchRecords.acted);
  plugins.onPulls = (repositoryId, pulls) => void branchRecords.pullsSeen(repositoryId, pulls).catch((error: unknown) => logFault('keeping what became of pull requests', error));

  const farBrowser = new FarBrowser(files, () => plugins.isOn('browser'));

  let isReplaced = false;
  let idleSince = Date.now();
  let agentsCheckedAt = Date.now();
  let purgedAt = Date.now();
  let goneOnAt = 0;
  let roomAt = Date.now();
  const callPlugin = async ({ pluginId, name, params, from, byUser, panelId }: Params<'callPlugin'>, { watches }: Window): Promise<Result<'callPlugin'>> => {
    // A preview never gets to what is real.
    if (from && isPreview(from.pluginId)) return { value: await previews.call(pluginId, name, params, from) };
    if (pluginId === STUDIO && name === 'did' && !from) {
      const { id, did } = z.object({ id: z.string(), did: StudioDid }).parse(params);
      previews.did(id, did);
      return { value: {} };
    }
    return { value: await plugins.call(pluginId, name, params, from, byUser, panelId === undefined ? null : { id: panelId, watches }) };
  };
  const watchPlugin = async ({ watchId, ...what }: Params<'watchPlugin'>, { send, watches }: Window): Promise<void> => {
    const { from } = what;
    const give = (value: unknown) => send({ type: 'plugin', watchId, value });
    if (from && isPreview(from.pluginId)) return previews.watch(watches, watchId, { ...what, params: what.params, from }, give);
    if (what.pluginId === STUDIO && !from && !watches.has(watchId)) {
      const stop = what.topic === 'work' ? previews.followJobs(give) : previews.follow(studio.known(z.object({ chatId: z.string() }).parse(what.params).chatId), give);
      watches.set(watchId, () => {
        watches.delete(watchId);
        stop();
      });
      return;
    }
    await plugins.watch(watches, watchId, what, give, (error) => {
      if (!(error instanceof ProblemError)) logFault(`following ${what.pluginId}`, error);
      send({ type: 'plugin-ended', watchId, problem: toProblem(explained(error)) });
    });
  };

  const server: EngineServer = new EngineServer({
    socketPath,
    key,
    build,
    snapshot: () => ({ ...store.snapshot(), summary: summaries.shown(), agents: chats.agentList(), specialists: specialists.list(), withSpecialists: specialists.withSpecialists, workersMode: specialists.workersMode, safeguards: safeguards(store), plugins: plugins.list(), lowRoom: chats.lowRoom, programs: chats.programs.list().flatMap(({ programs }) => programs), remote: remote.shown() }),
    lastSeq: () => store.lastSeq(),
    changesSince: (seq) => store.changesSince(seq),
    onConnected: (send) => {
      const asks = plugins.asks.list();
      if (asks.length) send({ type: 'plugin-asks', asks });
      send({ type: 'holdups', holdups: chats.holdups() });
      branchRecords.acted();
      if (Date.now() - agentsCheckedAt < AGENT_CHECK) return;
      agentsCheckedAt = Date.now();
      void chats.findAgents();
    },
    onReplaced: () => (isReplaced = true),
    onDamaged,
    handlers: {
      addProject: async ({ folder }) => ({ projectId: await addProject(store, folder, (projectId) => restoreProject(store, chats, plugins, projectId)) }),
      openRepository: async ({ folder }) => ({ repositoryId: (await openRepository(store, folder)).id }),
      trustRepository: async ({ repositoryId, brings }) => {
        await trustRepository(store, repositoryId, brings);
        return {};
      },
      updateRepository: (params) => {
        updateRepository(store, params);
        return {};
      },
      updateProject: (params) => {
        updateProject(store, params);
        return {};
      },
      lookAtProject: ({ projectId }) => lookAtProject(store, chats, plugins, projectId),
      removeProject: ({ projectId }) => {
        removeProject(store, chats, plugins, projectId);
        return {};
      },
      restoreProject: ({ projectId }) => {
        restoreProject(store, chats, plugins, projectId);
        return {};
      },
      startChat: async (params) => {
        return { chatId: await chats.startChat(params, { read: (sources) => plugins.read(sources) }) };
      },
      updateChat: async (params) => {
        await chats.updateChat(params);
        plugins.userActed();
        return {};
      },
      setDefaultMode: ({ agentId, modeId }) => {
        chats.setDefaultMode(agentId, modeId);
        return {};
      },
      loadChat: ({ chatId }, { send }) => {
        send({ type: 'chat', chatId, turns: store.turns(chatId), items: store.items(chatId) });
        return {};
      },
      sendMessage: async (params) => {
        await chats.sendMessage(params, (sources, room) => plugins.read(sources, room));
        plugins.userActed();
        return {};
      },
      addFile: (params) => files.add(params),
      addStills: (params) => files.addStills(params),
      removeFile: async (params) => {
        await files.remove(params);
        return {};
      },
      keepFiles: (params) => {
        files.keep(params);
        return {};
      },
      loadFile: (params) => files.load(params),
      loadPicture: ({ pictureId }) => ({ picture: store.picture(pictureId)?.data ?? null }),
      takeBackMessage: ({ chatId, messageId }) => chats.takeBackMessage(chatId, messageId),
      sendWaiting: ({ chatId }) => {
        chats.sendWaiting(chatId);
        return {};
      },
      removeChat: ({ chatId }) => {
        chats.removeChat(chatId);
        return {};
      },
      restoreChat: ({ chatId }) => {
        chats.restoreChat(chatId);
        return {};
      },
      continueChat: ({ chatId }) => {
        chats.continueChat(chatId);
        plugins.userActed();
        return {};
      },
      dismissContinue: ({ chatId, turnId }) => {
        chats.dismissContinue(chatId, turnId);
        plugins.userActed();
        return {};
      },
      goOnLater: ({ chats: which, isOn }) => {
        const refused = chats.goOnLater(which, isOn);
        plugins.userActed();
        return { refused };
      },
      goOnWith: async (params) => {
        const refused = await chats.goOnWith(params);
        plugins.userActed();
        return { refused };
      },
      returnToAgent: ({ chatId, agentId }) => {
        chats.returnToAgent(chatId, agentId);
        plugins.userActed();
        return {};
      },
      sendWaitingNow: ({ chatId, messageId }) => {
        chats.sendWaitingNow(chatId, messageId);
        plugins.userActed();
        return {};
      },
      stopTurn: ({ chatId }) => {
        chats.stop(chatId);
        return {};
      },
      stopProgram: async ({ chatId, programId }) => {
        await chats.programs.stop(chatId, programId);
        return {};
      },
      stopPrograms: async ({ chatId }) => {
        await chats.programs.stopAll(chatId);
        return {};
      },
      listKept: () => chats.listKept(),
      deleteKept: async ({ ids }) => {
        await chats.deleteKept(ids);
        return {};
      },
      forgetAddress: ({ repositoryId, address }) => {
        forgetAddress(store, repositoryId, address);
        return {};
      },
      forgetAllowed: ({ repositoryId, id }) => {
        forgetAllowed(store, repositoryId, id);
        return {};
      },
      answerApproval: async ({ allowed, forProject = false, toAuto = false, forChat = false, ...ask }) => {
        if (forChat && (!allowed || forProject || toAuto)) throw new ProblemError('invalid', 'Only a yes for this one goes together with a yes for the chat.');
        if (toAuto && (!allowed || forProject)) throw new ProblemError('invalid', 'Only a yes for this one goes together with Auto.');
        if (toAuto) await chats.allowInAuto(ask);
        else chats.answerApproval(ask, allowed, forChat ? 'chat' : forProject ? 'project' : null);
        return {};
      },
      answerRepository: async ({ answer, ...ask }) => {
        await chats.answerRepository(ask, answer);
        return {};
      },
      answerLimit: ({ limit, ...ask }) => {
        chats.answerLimit(ask, limit);
        return {};
      },
      loadDiff: (params) => chats.loadDiff(params),
      loadTaskDiff: (params) => chats.loadTaskDiff(params),
      loadMessages: ({ chatId }, { send }) => {
        send({ type: 'messages', chatId, messages: store.messages(chatId) });
        return {};
      },
      answerTeam: ({ answer, text, ...ask }) => {
        chats.answerTeam(ask, answer, text);
        return {};
      },
      suggestBranch: (result) => chats.suggestBranch(result),
      acceptResult: async (result) => {
        await studio.nameAuthor(store.chat(result.chatId)?.projectId ?? '');
        await chats.acceptResult(result);
        return {};
      },
      solveConflict: async (result) => {
        await chats.solveConflict(result);
        return {};
      },
      loadBranches: async ({ chatId, looks }) => ({ repositories: await branches.load(chatId, looks === true) }),
      loadOldBranches: ({ repositoryId }) => chats.loadOldBranches(repositoryId),
      removeBranches: async (params) => {
        const done = await chats.removeBranches(params);
        branches.acted(); // A chat can have had one of them.
        return done;
      },
      loadBranchChanges: (params) => chats.loadBranchChanges(params),
      loadBranchDiff: (params) => chats.loadBranchDiff(params),
      getNewerCommits: async (params) => ({ count: await chats.getNewerCommits(params) }),
      chooseBranch: async ({ chatId, places }) => ({ buildsOn: await chats.chooseBranch(chatId, places) }),
      lookAgain: async (result) => {
        await chats.lookAgain(result);
        return {};
      },
      keepBranches: async ({ chatId }) => ({ kept: await chats.keepBranches(chatId) }),
      throwAwayResult: async (result) => {
        await chats.throwAwayResult(result);
        return {};
      },
      bringBackResult: (result) => chats.bringBackResult(result),
      rewind: async (params) => chats.rewind(params),
      undoRewind: ({ chatId }) => chats.undoRewind(chatId),
      answerQuestion: ({ choices, text, ...ask }) => {
        chats.answerQuestion(ask, { choices, text });
        return {};
      },
      leaveQuestion: (ask) => {
        chats.leaveQuestion(ask);
        return {};
      },
      keepInView: (params) => {
        chats.keepInView(params);
        return {};
      },
      answerPlan: async ({ modeId, text, ...ask }) => {
        await chats.answerPlan(ask, { modeId, text });
        return {};
      },
      seeChat: ({ chatId, turnId }) => {
        chats.see(chatId, turnId);
        return {};
      },
      putLater: ({ all, until }) => {
        store.putLater(all, until);
        return {};
      },
      listDone: () => ({ all: store.done() }),
      setSummaries: ({ isOn, times }) => {
        summaries.set(isOn, times);
        return {};
      },
      seeSummary: ({ until }) => {
        summaries.seen(until);
        return {};
      },
      savePrompt: ({ id = randomUUID(), ...prompt }) => {
        store.putPrompt({ id, ...prompt });
        return { id };
      },
      removePrompt: ({ id }) => {
        store.removePrompt(id);
        return {};
      },
      saveSpecialist: ({ id, specialist }) => ({ id: specialists.save(id, specialist) }),
      switchSpecialist: ({ id, isOn, version }) => {
        specialists.switch(id, isOn, version);
        return {};
      },
      resetSpecialist: ({ id }) => {
        specialists.reset(id);
        return {};
      },
      removeSpecialist: ({ id }) => {
        specialists.remove(id);
        return {};
      },
      setWithSpecialists: ({ withSpecialists }) => {
        specialists.setWith(withSpecialists);
        return {};
      },
      setWorkersMode: ({ workersMode, agreesToFull }) => {
        specialists.setWorkersMode(workersMode, agreesToFull);
        return {};
      },
      setSafeguard: ({ id, isOn }) => {
        setSafeguard(store, id, isOn);
        return {};
      },
      resetSafeguards: () => {
        resetSafeguards(store);
        return {};
      },
      letTeamAsk: ({ chatId }) => chats.letTeamAsk(chatId),
      setTeamMode: (params) => chats.setTeamMode(params),
      undoLetTeamAsk: (params) => chats.undoLetTeamAsk(params),
      loadInstructions: ({ chatId }) => ({ all: store.instructions(chatId) }),
      letOtherDo: async (params) => {
        await chats.letOtherDo(params);
        return {};
      },
      agentCommands: async ({ agentId, projectId }) => ({ commands: await chats.agentCommands(agentId, projectId) }),
      setPlugin: async ({ pluginId, isOn }) => {
        await plugins.set(pluginId, isOn);
        return {};
      },
      setPluginField: ({ pluginId, field, value }) => {
        plugins.setField(pluginId, field, value);
        return {};
      },
      removePluginKey: ({ pluginId, keyId }) => {
        plugins.removeKey(pluginId, keyId);
        return {};
      },
      bindPluginKey: ({ pluginId, keyId, hash }) => ({ binding: plugins.bindKey(pluginId, keyId, hash) }),
      putPluginKey: ({ pluginId, keyId, binding, ...given }) => {
        plugins.putKey(pluginId, keyId, binding, given);
        return {};
      },
      closedPluginKeys: () => ({ keys: keys.closed() }),
      openPluginKeys: ({ keys: given }) => {
        plugins.openKeys(given);
        return {};
      },
      setPluginTool: ({ pluginId, hash, tool, choice }) => {
        plugins.setTool(pluginId, tool, choice, hash);
        return {};
      },
      setPluginAsksFirst: ({ pluginId, hash, asksFirst }) => {
        plugins.setAsksFirst(pluginId, asksFirst, hash);
        return {};
      },
      answerPluginAsk: ({ askId, allowed }) => {
        plugins.asks.answer(askId, allowed);
        return {};
      },
      stopPluginAsk: ({ askId }) => {
        plugins.asks.stop(askId);
        return {};
      },
      panelClosed: ({ panelId }, window) => {
        if (window.afar) farPanels.close(window, panelId);
        else plugins.asks.closed(panelId);
        return {};
      },
      setPluginAfar: ({ pluginId, hash, isDrawnAfar }) => {
        plugins.setDrawnAfar(pluginId, isDrawnAfar, hash);
        return {};
      },
      openFarPanel: (params, window) => farPanels.open(window, params),
      closeFarPanel: ({ panelId }, window) => (farPanels.close(window, panelId), {}),
      setPluginAccount: ({ pluginId, accountId, hash, filled, isPlain }) => {
        plugins.setAccount(pluginId, accountId, filled, isPlain, hash);
        return {};
      },
      signOutPlugin: ({ pluginId, accountId }) => {
        plugins.signOut(pluginId, accountId);
        return {};
      },
      beginPluginSignIn: ({ pluginId, accountId, hash, port }, { watches }) => {
        const begun = plugins.beginSignIn(pluginId, accountId, port, hash);
        // The app that listens for the browser is gone with its connection.
        watches.set(SIGN_IN, () => {
          watches.delete(SIGN_IN);
          accounts.cancel(begun.signInId);
        });
        return begun;
      },
      answerPluginSignIn: ({ signInId, address, sealed }) => ({ isIt: accounts.answer(signInId, address, sealed) }),
      cancelPluginSignIn: ({ signInId }) => {
        accounts.cancel(signInId);
        return {};
      },
      closedPluginAccounts: () => ({ accounts: accounts.closed() }),
      openPluginAccounts: ({ accounts: given }) => {
        accounts.open(given);
        return {};
      },
      runPluginCommand: async ({ pluginId, commandId, projectId, chatId }) => {
        plugins.userActed();
        await plugins.runCommand({ pluginId, commandId, projectId, chatId });
        return {};
      },
      leaveOutPlugins: async ({ isOut }) => {
        await plugins.leaveOut(isOut);
        return {};
      },
      showPlugins: ({ projectIds }, { watches }) => {
        plugins.showAt(watches, projectIds);
        return {};
      },
      pluginFailed: async ({ pluginId, hash, message }) => {
        await plugins.failed(pluginId, hash, message);
        return {};
      },
      lookAtPlugin: async ({ from, branch = null }) => ({ proposal: await outside.look({ from, branch }) }),
      startStudio: async ({ name, from = null }) => ({ projectId: await studio.start({ name, from }) }),
      lookAtStudio: async ({ chatId }) => ({ proposal: await studio.look(chatId) }),
      lookForUpdate: async ({ pluginId }) => ({ proposal: await outside.lookAgain(pluginId) }),
      installPlugin: async ({ proposalId }) => ({ pluginId: await outside.install(proposalId) }),
      usePluginVersion: async ({ pluginId, hash }) => ({ proposal: await outside.useVersion(pluginId, hash) }),
      removePlugin: async ({ pluginId, isForGood = false }) => {
        await outside.remove(pluginId, isForGood);
        return {};
      },
      undoRemovePlugin: async ({ pluginId }) => {
        await outside.undoRemove(pluginId);
        return {};
      },
      loadPluginFont: async ({ pluginId, hash, file }) => ({ data: isPreview(pluginId) ? previews.font(pluginId, hash, file) : await outside.font(pluginId, hash, file) }),
      callPlugin: async (given, window) => {
        const { panelId } = given;
        // A panel on another device says which one it is, and never whose: that was written down when it was opened.
        if (window.afar && panelId !== undefined) return farPanels.call(window, panelId, [given.pluginId, given.name, given.params], (from) => callPlugin({ ...given, from }, window));
        return callPlugin(given, window);
      },
      watchPlugin: async (given, window) => {
        const { panelId, watchId, ...what } = given;
        if (window.afar && panelId !== undefined) await farPanels.watch(window, panelId, watchId, [watchId, what.pluginId, what.topic, what.params], (from) => watchPlugin({ ...given, from }, window));
        else await watchPlugin(given, window);
        return {};
      },
      setInView: ({ isInView }, { watches }) => {
        plugins.setInView(watches, isInView);
        return {};
      },
      unwatchPlugin: ({ watchId }, { watches }) => {
        watches.get(watchId)?.();
        return {};
      },
      setRemote: async ({ isOn }) => {
        await remote.set(isOn);
        return {};
      },
      startPairing: (_, window) => remote.startPairing(window),
      cancelPairing: ({ code }, window) => {
        remote.cancelPairing(window, code);
        return {};
      },
      openLocal: ({ port, path }, window) => remote.openLocal(window, port, path),
      closeLocal: async ({ port }) => {
        await remote.closeLocal(port);
        return {};
      },
      renameDevice: ({ deviceId, name }) => {
        remote.rename(deviceId, name);
        return {};
      },
      removeDevice: ({ deviceId }) => {
        remote.remove(deviceId);
        return {};
      },
      listFolders: ({ path }) => listFolders(path),
      makeFolder: ({ path, name }) => makeFolder(path, name),
      browse: async ({ method, params }, window) => ({ value: await farBrowser.ask(window, { type: 'browse', method, params }) }),
      followBrowser: (_, window) => farBrowser.follow(window),
      followPage: async ({ pageId, ...size }, window) => (await farBrowser.ask(window, { type: 'follow', pageId, size }), {}),
      leavePage: async ({ pageId }, window) => (await farBrowser.ask(window, { type: 'leave', pageId }), {}),
      drewPicture: ({ pageId, number }, window) => (farBrowser.drew(window, pageId, number), {}),
      inputPage: async ({ pageId, input }, window) => (await farBrowser.ask(window, { type: 'input', pageId, input })) as Result<'inputPage'>,
      copyInPage: async ({ pageId, isCut = false }, window) => (await farBrowser.ask(window, { type: 'copy', pageId, isCut })) as Result<'copyInPage'>,
      readPage: async ({ pageId }, window) => (await farBrowser.ask(window, { type: 'read', pageId })) as Result<'readPage'>,
      givePageFiles: async (given, window) => (await farBrowser.giveFiles(window, given), {}),
      openApp: async () => {
        if (!farBrowser.isThere) await openApp();
        return {};
      },
      serveBrowser: (_, window) => (farBrowser.serve(window), {}),
      tellFar: (said, window) => farBrowser.said(window, said),
    },
  });
  const remote: Remote = new Remote({ store, files, build, web, panelFile: (token, path) => farPanels.file(token, path), way, accept: (line, afar) => server.accept(line, afar), isWatched: () => server.hasWindows() });
  chats.onHoldups = (holdups) => server.tell({ type: 'holdups', holdups });
  store.onChange = (change) => {
    server.broadcast(change);
    chats.tellHoldups();
    plugins.saw(change.change);
    branches.saw(change.change);
    branchRecords.saw(change.change);
    if (change.change.type === 'done') summaries.tell();
  };
  await refreshUntrusted(store);
  branchRecords.start();
  await server.listen();
  remote.start();

  // A turn that waits for the user cannot finish when no window can reach this engine. It is left
  // as it is; the next engine marks it as stopped and the chat offers Continue.
  const mayLeave = () => (isReplaced ? !chats.isWorking() : Date.now() - idleSince >= idleTime);
  // Nobody who is away can start it again, so while other devices may come it stays.
  const isNeeded = () => server.hasWindows() || remote.isNeeded || !chats.isIdle() || plugins.isRunning();
  let isLeaving = false;
  /** The engine of the other version goes on with what agents left running. */
  async function leave() {
    isLeaving = true;
    if (isReplaced) await remote.end();
    else await chats.endAllPrograms().catch((error: unknown) => logFault('stopping what agents left running', error));
    // That can take seconds, and a window can have come meanwhile.
    if (isNeeded()) idleSince = Date.now();
    isLeaving = false;
    if (!mayLeave()) return;
    clearInterval(clock);
    onDone();
  }

  const clock = setInterval(() => {
    const now = Date.now();
    if (isNeeded()) idleSince = now;
    summaries.look();
    if (isLeaving) return;
    if (mayLeave()) return void leave();
    if (now - goneOnAt >= GO_ON_CHECK) {
      goneOnAt = now;
      chats.goOnDue(now);
    }
    if (now - purgedAt >= PURGE_CHECK) {
      purgedAt = now;
      void chats.purge().then(() => {
        if (store.isOpen) purgeProjects(store);
        return chats.parkOld();
      });
      void files.purge().catch((error: unknown) => logFault('deleting files that were not sent', error));
      void outside.purge().catch((error: unknown) => logFault('emptying removed plugins', error));
    }
    if (server.hasWindows() && now - roomAt >= ROOM_CHECK) {
      roomAt = now;
      void chats.checkRoom();
    }
    if (server.hasWindows() && now - agentsCheckedAt >= AGENT_CHECK) {
      agentsCheckedAt = now;
      void chats.findAgents('inTrouble');
    }
  }, 200);

  return {
    /** Before `close`, when Puffin really quits: what agents left running ends too, and what leads other devices here goes. */
    async endPrograms() {
      clearInterval(clock);
      await Promise.all([remote.end(), chats.endAllPrograms()]);
    },
    /** What agents left running goes on, for the next engine. */
    close() {
      clearInterval(clock);
      remote.close();
      server.close();
      branches.stop();
      branchRecords.stop();
      void plugins.close();
      void previews.close();
      store.close();
    },
  };
}
