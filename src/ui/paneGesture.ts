import { createContext } from 'react'

// A child with its own horizontal interaction reserves the current touch
// sequence only. No native events, screens or responder handles are stored.
export const ReservePaneSwipe = createContext<(() => void) | undefined>(undefined)
