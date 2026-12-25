// A swipe already translates the entire chat. Closing the card as well would
// re-centre the greeting under the user's finger, even on a cancelled swipe.
export function starterPresentation(typing: boolean, covered: boolean, reduceMotion: boolean) {
  const paused = typing || covered
  return {
    paused,
    target: typing ? 0 : 1,
    duration: reduceMotion ? 0 : typing ? 155 : 205,
    accessibilityElementsHidden: paused,
    importantForAccessibility: paused ? 'no-hide-descendants' as const : 'auto' as const,
    pointerEvents: paused ? 'none' as const : 'auto' as const,
  }
}

export function currentStarterCopy(
  result: { key: string; input: string; prompts: string[] } | undefined,
  key?: string,
  input?: string,
) {
  return result && result.key === key && result.input === input ? result.prompts : undefined
}
