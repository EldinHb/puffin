/** The engine takes no more. */
export const MOST_TIMES = 4;

const USUAL = ['18:00', '11:00', '16:00', '09:00', '14:00'];

/** What a new time of a summary begins with. */
export const freeTime = (times: string[]) => USUAL.find((time) => !times.includes(time)) ?? '12:00';
