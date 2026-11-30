import { type LinkState, setLinkState } from '../link-state'

import './mock-backend'

const params = new URLSearchParams(location.search)
const path = params.get('path') ?? '/'
// expert=1 / expert=0 opens the preview with expert mode on or off.
const expert = params.get('expert')
if (expert !== null) localStorage.setItem('origami.expertMode', expert)
// mode=proxy / mode=tun opens with that connect mode ("Браузер и программы" / "Весь компьютер").
const mode = params.get('mode')
if (mode !== null) localStorage.setItem('origami.connectMode', mode)
// focus=<group name> opens the Servers tab on that service, as the home server plate does.
const focus = params.get('focus')
// link=noInternet / link=down opens with that state of the link.
const link = params.get('link')
if (link) setLinkState(link as LinkState)
// qr=1 opens the Subscriptions tab with the QR code, as the home subscription frame does.
const usr = focus
  ? { origamiFocusGroup: focus }
  : params.get('qr') === '1'
    ? { origamiQr: true }
    : null
history.replaceState(usr ? { usr, key: 'preview', idx: 0 } : null, '', path)

void import('../../main')
