import type { Components, Theme } from '@mui/material'

import { paperFonts, paperTokens, type PaperMode } from './tokens'

// Design A3 for stock MUI components: flat raised buttons with a thin border, the orange fill only
// on the main action, frames on dialogs and menus.
export const paperComponents = (mode: PaperMode): Components<Theme> => {
  const t = paperTokens[mode]
  return {
    MuiButton: {
      styleOverrides: {
        root: {
          borderRadius: 4,
          textTransform: 'none',
          fontWeight: 600,
          fontFamily: paperFonts.body,
          variants: [
            {
              props: { variant: 'text', color: 'primary' },
              style: { color: t.ink },
            },
          ],
        },
        contained: {
          backgroundColor: t.acc,
          color: t.onAcc,
          border: `1px solid ${t.acc}`,
          '&:hover': { backgroundColor: t.acc, filter: 'brightness(0.92)' },
          '&.Mui-disabled': {
            borderColor: t.line,
          },
        },
        outlined: {
          borderColor: t.border,
          backgroundColor: t.raised,
          color: t.ink,
          '&:hover': { borderColor: t.border, backgroundColor: t.sunk },
        },
      },
    },
    MuiDialog: {
      styleOverrides: {
        paper: {
          backgroundColor: `${t.panel} !important`,
          border: `2px solid ${t.frame}`,
          borderRadius: 3,
        },
      },
    },
    MuiDialogTitle: {
      styleOverrides: {
        root: {
          fontFamily: paperFonts.body,
          fontSize: 20,
          lineHeight: '26px',
          fontWeight: 600,
        },
      },
    },
    MuiMenu: {
      styleOverrides: {
        paper: {
          backgroundColor: t.raised,
          border: `1px solid ${t.border}`,
          borderRadius: 4,
        },
      },
    },
    MuiChip: {
      styleOverrides: {
        root: { borderRadius: 3 },
      },
    },
    MuiTooltip: {
      styleOverrides: {
        tooltip: { backgroundColor: t.ink, color: t.sheet, fontSize: 12 },
      },
    },
    MuiSwitch: {
      styleOverrides: {
        switchBase: {
          '&.Mui-checked': { color: t.sheet },
          '&.Mui-checked + .MuiSwitch-track': {
            backgroundColor: t.ink,
            opacity: 1,
          },
        },
      },
    },
    MuiListItemButton: {
      styleOverrides: {
        root: {
          borderRadius: 4,
          '&.Mui-selected': { backgroundColor: t.sunk },
          '&.Mui-selected:hover': { backgroundColor: t.sunk },
        },
      },
    },
  }
}
