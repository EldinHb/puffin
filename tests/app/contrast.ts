import type { Page } from '@playwright/test';

/** All text on the page with less contrast than 4.5 to what is really behind it. */
export const weakText = (page: Page) =>
  page.evaluate(() => {
    const pen = new OffscreenCanvas(1, 1).getContext('2d', { willReadFrequently: true })!;
    type Rgba = [number, number, number, number];
    const read = (colour: string): Rgba => {
      pen.clearRect(0, 0, 1, 1);
      pen.fillStyle = colour;
      pen.fillRect(0, 0, 1, 1);
      const [r, g, b, a] = pen.getImageData(0, 0, 1, 1).data;
      return [r!, g!, b!, a! / 255];
    };
    const over = (top: Rgba, below: Rgba): Rgba => [0, 1, 2].map((at) => top[at]! * top[3] + below[at]! * (1 - top[3])).concat(1) as Rgba;
    const light = (colour: Rgba) => {
      const [r, g, b] = [0, 1, 2].map((at) => {
        const part = colour[at]! / 255;
        return part <= 0.04045 ? part / 12.92 : ((part + 0.055) / 1.055) ** 2.4;
      });
      return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
    };
    const weak: string[] = [];
    let count = 0;
    let lowest = 99;
    const texts = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    for (let node = texts.nextNode(); node; node = texts.nextNode()) {
      const text = node.textContent!.trim();
      const element = node.parentElement!;
      if (!text || element.closest('.sr, script, style') || !element.checkVisibility({ visibilityProperty: true, opacityProperty: true, contentVisibilityAuto: true })) continue;
      const range = document.createRange();
      range.selectNodeContents(node);
      const box = range.getClientRects()[0];
      if (!box?.width) continue;
      // Panes and what is in them are not inside each other, so this looks at the screen and not at parents.
      const stack = document.elementsFromPoint(box.left + Math.min(box.width / 2, 40), box.top + box.height / 2);
      const at = stack.indexOf(element);
      if (at === -1) continue; // Scrolled away, or below something else.
      let ground: Rgba = [255, 255, 255, 1];
      for (const one of stack.slice(at).reverse()) ground = over(read(getComputedStyle(one).backgroundColor), ground);
      const ink = read(getComputedStyle(element).color);
      for (let one: Element | null = element; one; one = one.parentElement) ink[3] *= Number(getComputedStyle(one).opacity);
      const [high, low] = [light(over(ink, ground)), light(ground)].sort((a, b) => b - a) as [number, number];
      const contrast = (high + 0.05) / (low + 0.05);
      count++;
      lowest = Math.min(lowest, contrast);
      if (contrast < 4.5) weak.push(`${contrast.toFixed(2)} “${text.slice(0, 40)}” in ${element.tagName.toLowerCase()}.${element.className}`);
    }
    return { count, lowest: Number(lowest.toFixed(2)), weak: [...new Set(weak)] };
  });
