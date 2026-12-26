import { showNotice } from '@/services/notice-service'

import { explainSubscriptionError } from '../errors'

/** Says why a subscription was not added or updated, in plain words when the reason is known. */
export const showSubscriptionError = (error: unknown) => {
  const reason = explainSubscriptionError(error)
  // Nothing broke: the VPN goes on with the previous subscription.
  if (reason === 'origami.notices.profileKept')
    showNotice.warning(reason, undefined, 10000)
  else showNotice.error(reason ?? error)
}
