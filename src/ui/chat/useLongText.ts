import { useLayoutEffect, useRef, useState, type RefObject } from 'react';
import { flushSync } from 'react-dom';

/** Longer than this never fits, and is not measured at each key. */
const TOO_LONG = 1000;
/** For the caret. */
const SPARE = 4;
/** What has to be free before the text goes back beside the row, so that it does not jump at the edge. */
const CLEARLY = 40;

const paper = document.createElement('canvas').getContext('2d')!;

function widthOf(text: string, box: HTMLElement): number {
  const { fontStyle, fontWeight, fontSize, fontFamily, letterSpacing } = getComputedStyle(box);
  paper.font = `${fontStyle} ${fontWeight} ${fontSize} ${fontFamily}`;
  paper.letterSpacing = letterSpacing === 'normal' ? '0px' : letterSpacing;
  return paper.measureText(text).width;
}

/**
 * Whether the text of a message needs the full width, with the row of chips and buttons below it: it does not fit on the
 * one line that it has beside that row. Known before anything is drawn. It goes back when the box is empty or the text clearly fits.
 */
export function useLongText(form: RefObject<HTMLFormElement | null>, box: RefObject<HTMLTextAreaElement | null>, text: string): boolean {
  const [isLong, setLong] = useState(false);
  /** The room beside the row, and how wide the form was then. Below the text the row does not tell. */
  const beside = useRef<{ room: number; whole: number } | null>(null);

  const judge = useRef(() => {});

  useLayoutEffect(() => {
    judge.current = () => {
      const whole = form.current?.clientWidth;
      if (!whole || !box.current) return; // Not in view. Its size comes when it is.
      if (!isLong) beside.current = { room: box.current.clientWidth, whole };
      const { room, whole: before } = beside.current!;
      const free = room + whole - before - SPARE - (isLong ? CLEARLY : 0);
      const fits = text.length <= TOO_LONG && !/[\n\t]/.test(text) && widthOf(text, box.current) <= free;
      setLong(text !== '' && !fits);
    };
    judge.current();
  }, [form, box, text, isLong]);
  useLayoutEffect(() => {
    // Also when a chip or a button beside the text gets wider. Before the next frame, so nobody sees it cut.
    const sizes = new ResizeObserver(() => flushSync(() => judge.current()));
    sizes.observe(form.current!);
    sizes.observe(form.current!.lastElementChild!);
    return () => sizes.disconnect();
  }, [form]);
  return isLong;
}
