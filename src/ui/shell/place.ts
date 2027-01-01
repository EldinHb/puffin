import { copyText } from './copy.ts';

// A file or folder of the computer that the engine is on. Its Finder is only at hand in its own window.

export const showWords = () => (window.puffin.here.finder ? 'Show in Finder' : 'Copy the path');

export const showPlace = (path: string) => void (window.puffin.here.finder ? window.puffin.showInFinder(path) : copyText(path));
