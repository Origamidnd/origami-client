import { BaseErrorBoundary } from '@/components/base'
import { useExpertMode } from '@/origami/expert-mode'
import { ExpertSettings } from '@/origami/settings/expert-settings'
import { OrigamiSettings } from '@/origami/settings/origami-settings'
import { showNotice } from '@/services/notice-service'

const SettingPage = () => {
  const expert = useExpertMode()

  const onError = (err: any) => {
    showNotice.error(err)
  }

  // OrigamiVPN: our settings first; in expert mode the stock ones follow in folding rows.
  return (
    <BaseErrorBoundary>
      <div className="a3-page">
        <OrigamiSettings>
          {expert && <ExpertSettings onError={onError} />}
        </OrigamiSettings>
      </div>
    </BaseErrorBoundary>
  )
}

export default SettingPage
