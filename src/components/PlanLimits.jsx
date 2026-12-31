import { useLanguage } from '../i18n/useLanguage.js'
import { useLocalizedHeading } from '../lib/formatHeading.js'
import { planLimits } from '../content/planLimits.js'

export function PlanLimits() {
  const { t, lang } = useLanguage()
  const formatHeading = useLocalizedHeading()
  const plans = ['free', 'plus', 'pro'].map((plan) => t(`pricing.${plan}.name`))

  const format = (value, { unit, countsOwner }) => {
    if (value === -1) return t('pricing.limits.allSaved')
    const number = (countsOwner ? value - 1 : value).toLocaleString(lang === 'sv' ? 'sv-SE' : 'en-US')
    return unit === 'days' ? t('pricing.limits.days', { count: number }) : number
  }

  return (
    <div className="plan-limits">
      <h3 id="plan-limits-title">{formatHeading(t('pricing.limits.title'))}</h3>
      <div className="plan-limits-scroll">
        <table aria-labelledby="plan-limits-title">
          <thead>
            <tr>
              <th scope="col">{t('pricing.limits.limit')}</th>
              {plans.map((name) => <th key={name} scope="col">{name}</th>)}
            </tr>
          </thead>
          <tbody>
            {planLimits.map((row) => (
              <tr key={row.key}>
                <th scope="row">{row[lang] ?? row.en}</th>
                {row.values.map((value, index) => <td key={plans[index]}>{format(value, row)}</td>)}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="pricing-note">{t('pricing.limits.note')}</p>
    </div>
  )
}
