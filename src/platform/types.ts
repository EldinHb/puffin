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
}

// The engine's half.

export interface Processes {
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
  reports: Reports;
}

export interface Shell {
  /** The environment and umask of the user's terminal. */
  environment(): Promise<{ env: NodeJS.ProcessEnv; umask: string }>;
  /** Runs what the user wrote, with one output for all that it says, and nothing to read. */
  run(command: string): Start;
}

/** What the system tells of a file. */
interface Owned {
  uid: number;
  mode: number;
}

export interface Disk {
  isMine(stat: Owned): boolean;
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
  /**
   * In the home folder: versions of languages, and packages that were downloaded. Only to read. Not the
   * folders around them, because those hold keys too, such as `.cargo/credentials.toml`.
   */
  tools: string[];
  /** What is different in the environment for programs that cannot write outside their room. */
  forRoom(env: Record<string, string | undefined>): Record<string, string>;
}

export interface EngineHalf {
  processes: Processes;
  ports: Ports;
  copies: Copies;
  sandbox: Sandbox;
  shell: Shell;
  disk: Disk;
}

// The window's half.

export interface Desktop {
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
  /** At once, also one that does not listen any more. */
  end(pid: number): void;
}

export interface WindowHalf {
  desktop: Desktop;
  host: Host;
}
