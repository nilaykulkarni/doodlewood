export function normalizeMovieName(value: string): string {
  return value
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]/g, "")
    .replace(/(.)\1+/g, "$1");
}

function typoDistance(left: string, right: string): number {
  const distances = Array.from(
    { length: left.length + 1 },
    () => Array<number>(right.length + 1).fill(0),
  );

  for (let i = 0; i <= left.length; i += 1) distances[i][0] = i;
  for (let j = 0; j <= right.length; j += 1) distances[0][j] = j;

  for (let i = 1; i <= left.length; i += 1) {
    for (let j = 1; j <= right.length; j += 1) {
      const substitutionCost = left[i - 1] === right[j - 1] ? 0 : 1;
      distances[i][j] = Math.min(
        distances[i - 1][j] + 1,
        distances[i][j - 1] + 1,
        distances[i - 1][j - 1] + substitutionCost,
      );

      if (
        i > 1 && j > 1 &&
        left[i - 1] === right[j - 2] &&
        left[i - 2] === right[j - 1]
      ) {
        distances[i][j] = Math.min(distances[i][j], distances[i - 2][j - 2] + 1);
      }
    }
  }

  return distances[left.length][right.length];
}

export function isMovieGuessCorrect(guess: string, answer: string): boolean {
  const normalizedGuess = normalizeMovieName(guess);
  const normalizedAnswer = normalizeMovieName(answer);
  if (!normalizedGuess || !normalizedAnswer) return false;
  if (normalizedGuess === normalizedAnswer) return true;

  const answerWords = answer
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .match(/[a-z0-9]+/g) ?? [];
  if (answerWords.some(word => word.length >= 5 && normalizeMovieName(word) === normalizedGuess)) {
    return true;
  }

  const answerLength = normalizedAnswer.length;
  const allowedTypos = answerLength < 5 ? 0 : answerLength < 12 ? 1 : answerLength < 24 ? 2 : 3;
  if (Math.abs(normalizedGuess.length - answerLength) > allowedTypos) return false;

  return typoDistance(normalizedGuess, normalizedAnswer) <= allowedTypos;
}
