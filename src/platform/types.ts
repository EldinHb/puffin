// What Puffin needs from the system it runs on. Each system has a folder that gives all of it, and only `index.ts`
// chooses one. The window and the engine can be on different computers, so each has a half of its own.
//
// What starts a program gives the program and its arguments, and does not start it: only the engine starts programs
// that can outlive it, because it writes each one down first.

/** A program and its arguments. */
export type Start = [program: string, args: string[]];

/** Why something cannot be done here, in a sentence for the user. */
export interface Reason {
  message: string;
  /** What to do about it. */
  fix?: string;
}

// The engine's half.

/** What has to be the same before a process is ended: its number can belong to another one by now. */
export interface Process {
  pid: number;
  /** Its process group. An agent and what it starts have groups of their own. */
  group: number;
  /** When it started, as an ISO date. */
  started: string;
  /** Only the program: its arguments may hold a password. */
  program: string;
}
export interface Listed extends Process {
  parent: number;
  /** It ended, and only its number is still there, until what started it looks. It does nothing any more. */
  isOver?: boolean;
}

/** What of a child is needed to end it. */
interface Child {
  kill(signal: NodeJS.Signals): boolean;
}

export interface Processes {
  /** To start a program in a group of its own, so that `end` reaches all that it started. */
  ownGroup: { detached: boolean };
  /**
   * The same program, held back: it does nothing until it can read a line on pipe 3, and leaves when that closes before.
   * With `isWatched` the shell that began it stays until that pipe closes, or gives a second line, and says its exit code on pipe 4.
   */
  heldBack(command: string, args: string[], isWatched?: boolean): Start;
  list(): Promise<Listed[]>;
  identify: (pid: number) => Process | null;
  /** A start as an earlier version wrote it down. What is not a date stays as it is, and fits no process. */
  startOf: (started: string) => string;
  /** When it started as versions before UTC read it, which can work beside this one. */
  localStartOf(pid: number): string;
  /**
   * What has one of these texts in its environment. The system does not show that of its own programs, so this is no
   * substitute for looking in time.
   */
  marked(texts: string[]): Promise<Set<number>>;
  /** What works in this folder now, or below it. */
  workingIn(folder: string): Promise<Set<number>>;
  /** With this signal any program opens the debugger of Node. */
  debugSignal: NodeJS.Signals;
  /** Whether what started it is gone. */
  isLoose(one: Listed): boolean;
  /** Asks these groups and programs to end, or ends them at once. One that is gone is no fault. */
  end(groups: number[], pids: number[], how: 'ask' | 'now'): void;
  endNow(child: Child): void;
  /** So that it cannot start more, until it is ended. */
  freeze(child: Child): void;
  /** The command line of each. */
  commandsOf(pids: number[]): Promise<Map<number, string>>;
  /** On which ports each of these waits for a browser or another program. */
  portsOf(pids: number[]): Promise<Map<number, number[]>>;
  /** Changes with every start of the computer. Empty when the system does not tell. */
  bootId(): string;
  /** The folder that a program works in now. Null when it is gone, or not of this user. */
  folderOf(pid: number): Promise<string | null>;
  /** Of each that still runs: its memory in kilobytes, and its processor time in milliseconds. */
  useOf(pids: number[]): Promise<{ pid: number; memory: number; time: number }[]>;
}

export interface Listener {
  pid: number;
  program: string;
}

export interface Ports {
  /** The address at which only this computer reaches a port. */
  local: string;
  /** From and up to which one the system gives when nobody asks for a certain one. */
  given: [from: number, to: number];
  /** By port, what has it open now. Not what another user of this computer runs. Fails when it cannot look: that is another answer than none. */
  listeners(): Promise<Map<number, Listener>>;
}

/** Files that go to one folder, which is there already. They keep their names. */
export interface Batch {
  from: string[];
  to: string;
}

export interface Copies {
  /**
   * Copies that share their room on the disk with the original, until one of the two changes. A full copy where the disk
   * cannot share. Returns whether all of it worked. After a stop it waits until nothing writes any more.
   */
  clone(batches: Batch[], signal?: AbortSignal): Promise<boolean>;
  /** A file that the user locked must not be locked in a copy. */
  unlock(folder: string, signal?: AbortSignal): Promise<void>;
  /** One file, with its rights and with what the system keeps with it, such as tags. */
  file(from: string, to: string): Promise<void>;
  /** What copies a folder with all that is in it, when the two folders are added. With the mark that a file came from the internet. */
  folder: Start;
}

/** What a command can do. It always reaches only this computer, and has no other program do something outside its sandbox. */
export interface Rules {
  /** The only places where it writes. */
  writes: string[];
  /** Within those, where it does not. */
  guarded: string[];
  /** On this computer. */
  ports: 'all' | number[];
  /** With this it also reads only what is named here and what programs need, and gets no names of other computers. */
  alone?: {
    closed: string[];
    /** Within what is closed. */
    open: string[];
    /** Also when it lies in something that is open. */
    hidden: string[];
    own: string[];
  };
  /** With this, `reports` tells what was refused. */
  mark?: string;
}

/** What the sandbox refused, in the words of the system itself. A program can print anything, but cannot write these. */
export interface Reports {
  /** Tells everything with this mark, a line for each. It goes when its input ends, so also when the engine is killed. */
  reader(mark: string): Start;
  /** What one line says that something was refused, or null. */
  read(line: string, mark: string): string | null;
  /** The place or port in that. */
  about(said: string): { place?: string; port?: number };
  /** Tries to read this file where that is refused, so that there is something to tell. */
  provoke(path: string, mark: string, timeout: number): Promise<void>;
  /** Whether this is about that try. */
  isOf(said: string, path: string): boolean;
}

export interface Sandbox {
  can(what: 'commands' | 'plugins'): true | Reason;
  /** `file` is where the rules can go when they are too long for an argument. */
  around(command: Start, rules: Rules, file?: string): Promise<Start>;
  /** A program that sees nothing but itself, and only talks over its pipes. */
  sealed(program: string, args: string[]): Start;
  /**
   * For an agent that only looks. It and what it starts write only in these places, whatever tool it has for it, and read of
   * what is closed only what is open. It keeps the network, because its model is there.
   */
  looking(command: Start, places: { writes: string[]; /** Never, also inside of those. */ guarded: string[]; closed: string[]; open: string[] }): Start;
  /** For the system's own readers of files of others: no network, and it writes only in this folder. */
  reading(command: Start, room: string): Start;
  reports: Reports;
}

export interface Shell {
  /** The environment and umask of the user's terminal, when it is opened with this one. */
  environment(from: NodeJS.ProcessEnv): Promise<{ env: NodeJS.ProcessEnv; umask: string }>;
  /** Runs what the user wrote, with one output for all that it says, and nothing to read. */
  run(command: string): Start;
  /** Runs a script, with these as `$0`, `$1` and so on. */
  script(text: string, ...args: string[]): Start;
  /** When nothing says which one the user has. */
  fallback: string;
  /** For `LC_ALL`. */
  utf8: string;
  /** Where people install programs, beside what is on the path. */
  programFolders(): string[];
  /** Whether nothing else runs in the terminal of this shell. True when nobody can tell. */
  isInFront(pid: number): Promise<boolean>;
}

/** What the system tells of a file. */
interface Owned {
  uid: number;
  mode: number;
}
interface Numbered {
  ino: number;
}

/** Another one for another file. It is a number, because the index of git has it too, and chats keep it. */
export type FileId = number;

export interface Disk {
  /** What the user calls this computer. */
  computerName(): Promise<string>;
  /** For names of files that others must not have. */
  userId: number;
  isMine(stat: Owned): boolean;
  idOf(stat: Numbered): FileId;
  /** What the index of git keeps of that. */
  idInGit(id: FileId): FileId;
  /** When it was made, wherever it was moved since. */
  madeAt(stat: { birthtimeMs: number }): number;
  /** Of a folder, for as long as it exists: another one in its place gets another text. */
  identityOf(stat: { ino: bigint; birthtimeNs: bigint }): string;
  /** The tops of the disks that were connected. */
  disks(): string[];
  /** The top of the connected disk on which this is, also when it is not there now. */
  diskOf(path: string): string | null;
  /** Whether others can do nothing with it. */
  isPrivate(stat: Owned): boolean;
  canOthersWrite(stat: Owned): boolean;
  setRights(path: string, mode: number): void;
  /** For the user, to type. */
  commandToClose(folder: string): string;
  /** The names at the top of the disk that belong to the system and to programs. */
  ofSystem: Set<string>;
  /** Everything of the system that is there, for a sandbox in which all is closed that nobody names. */
  systemPlaces(): string[];
  /** In those, where data of the user can be. */
  ofUser: string[];
  /** Where programs put what nobody misses. The first is as the system itself names it. */
  temporary: string[];
  /** In the home folder: before a program may look in there, the system asks the user at the screen, and the program stands still until the answer. */
  asksFirst: string[];
  /** Where people keep keys, from their home folder. */
  keyPlaces: string[];
  /** How a user gives themselves a right that a folder lacks. */
  howToOpen: string;
  /** That it came from the internet. Without it the system opens a copy with no question, for instance from a preview. */
  keepMark(from: string, to: string): void;
  /**
   * In the home folder: versions of languages, and packages that were downloaded. Only to read. Not the
   * folders around them, because those hold keys too, such as `.cargo/credentials.toml`.
   */
  tools: string[];
  /** What is different in the environment for programs that cannot write outside their room. */
  forRoom(env: Record<string, string | undefined>): Record<string, string>;
}

/** The system's own readers of images and PDFs. What is in those can come from others, so each runs closed off, and writes only in `room`. */
export interface Pictures {
  /** Null when the system cannot read it as an image. */
  sizeOf(path: string, room: string): Promise<{ width: number; height: number } | null>;
  /** With `most` it gets at most so many pixels along the longest side. */
  convert(from: string, to: string, room: string, how: { format: 'png' | 'jpeg'; most?: number }): Promise<void>;
  /** Turns and mirrors an image in its place. */
  turn(path: string, room: string, how: { by?: 90 | 180 | 270; mirror?: 'horizontal' | 'vertical' }): Promise<void>;
  /** Writes its text in one file, or without any the first pages as pictures: `<page>01.jpg` and so on. Fails when it cannot be read. */
  openPdf(path: string, room: string, to: { text: string; page: string; most: number; size: number }): Promise<{ pages?: number; hasText?: boolean; letters?: number }>;
}

/** The program with which the user's own devices reach each other. */
export interface Tailscale {
  /** Where the app has its program, beside what is on the path. */
  places(): string[];
  /** So that the program of the app does what a command says, and does not open its window. */
  env: Record<string, string>;
}

/** The Puffin app on this computer, for somebody who is not there. */
export interface Opener {
  /** Opens the app of which this is the program, behind what the user does there, with this in its environment. Null when the program belongs to no app. */
  open(program: string, env: Record<string, string>): Start | null;
}

export interface EngineHalf {
  opener: Opener;
  processes: Processes;
  ports: Ports;
  copies: Copies;
  sandbox: Sandbox;
  shell: Shell;
  disk: Disk;
  pictures: Pictures;
  tailscale: Tailscale;
}

// The window's half.

export interface Desktop {
  /** Where the system keeps what only Puffin may read. Electron asks for it, and says nothing when that is no real safe. */
  safe: { isReal: boolean; closed: Required<Reason> };
  words: {
    /** The name of the system. */
    system: string;
  };
  /** What the system says about proxies. Empty when it says nothing. */
  proxySettings(): string;
  /** So that the system checks a program that came from the web before it runs. Gives whether the mark is on it. */
  markDownload(path: string): Promise<boolean>;
  /** Electron cannot say which keys are held before a window has the keyboard. */
  isShiftHeld(): Promise<boolean>;
}

/** The computer that the engine is on. */
export interface Host {
  /** In bytes, for the path of a socket. */
  longestSocketPath: number;
  /** The command line of a program, or null when it does not run any more. */
  commandOf(pid: number): Promise<string | null>;
  /** Another text when it used more. Null when nobody can tell. */
  processorTime(pid: number): Promise<string | null>;
  /** The same for this one together with all that came from it. */
  processorTimeOfAll(pid: number): Promise<string | null>;
  /** Everything of this user that has the file open. Null when nobody can tell. */
  openedBy(path: string): Promise<number[] | null>;
  /** At once, also one that does not listen any more. */
  end(pid: number): void;
}

export interface WindowHalf {
  desktop: Desktop;
  host: Host;
}
