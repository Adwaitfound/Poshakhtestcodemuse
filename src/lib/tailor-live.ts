export function elapsedProductionTime(start?: string, end: string | number = Date.now()): string {
  const startTime = start ? Date.parse(start) : NaN;
  const endTime = typeof end === 'number' ? end : Date.parse(end);
  if (!Number.isFinite(startTime) || !Number.isFinite(endTime)) return 'Not recorded';
  const seconds = Math.floor(Math.max(0, endTime - startTime) / 1000);
  const days = Math.floor(seconds / 86400);
  const hours = Math.floor(seconds % 86400 / 3600);
  const minutes = Math.floor(seconds % 3600 / 60);
  return `${days ? `${days}d ` : ''}${String(hours).padStart(2, '0')}:${String(minutes).padStart(2, '0')}:${String(seconds % 60).padStart(2, '0')}`;
}

export function moveLiveTask(order: string[], dragged: string, target: string): string[] {
  if (dragged === target || !order.includes(dragged) || !order.includes(target)) return order;
  const reordered = order.filter(id => id !== dragged);
  reordered.splice(order.indexOf(target), 0, dragged);
  return reordered;
}

export function firstProductionStart(tasks: { startedAt?: string }[]): string | undefined {
  return tasks.map(task => task.startedAt).filter((start): start is string => Boolean(start && Number.isFinite(Date.parse(start)))).sort((left, right) => Date.parse(left) - Date.parse(right))[0];
}