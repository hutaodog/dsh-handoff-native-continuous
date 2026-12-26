// Pure scheduling rules from native-compaction.js (MIT). See LICENSE and codex/test.
export function nativeDisplayState(state, config) {
  if (config.nativeCompactionEnabled !== true) return state
  return { ...state,
    turn: Math.max(0, (state.turn ?? 0) - (state.nativeBaseTurn ?? 0)),
    step: Math.max(0, (state.step ?? 0) - (state.nativeBaseStep ?? 0)),
  }
}

export function nativeThresholds(state, config) {
  const display = nativeDisplayState(state, config)
  const ratio = display.contextWindow > 0 ? display.lastInputTokens / display.contextWindow : 0
  return {
    turn: display.turn >= config.nativeTurnsSoft,
    step: display.step >= config.nativeStepsSoft,
    context: ratio >= config.nativeContextSoft,
  }
}

export function nativeDue(state, config) {
  if (config.nativeCompactionEnabled !== true || state.nativePending !== null && state.nativePending !== undefined) return false
  return Object.values(nativeThresholds(state, config)).some(Boolean)
}
