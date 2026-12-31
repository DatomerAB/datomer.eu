import { marked } from 'marked'
import { demoteHeadings } from '../../lib/demoteHeadings.js'
import par_0_1_9_beta_2026123103 from './2026-12-31-par-0.1.9-beta.2026123103.md?raw'
import par_0_1_9_beta_2026123103_sv from './2026-12-31-par-0.1.9-beta.2026123103.sv.md?raw'
import par_0_1_9_beta_2026123102 from './2026-12-31-par-0.1.9-beta.2026123102.md?raw'
import par_0_1_9_beta_2026123102_sv from './2026-12-31-par-0.1.9-beta.2026123102.sv.md?raw'
import par_0_1_9_beta_2026122902 from './2026-12-30-par-0.1.9-beta.2026122902.md?raw'
import par_0_1_9_beta_2026122902_sv from './2026-12-30-par-0.1.9-beta.2026122902.sv.md?raw'
import par_0_1_9_beta_2026101602 from './2026-10-16-par-0.1.9-beta.2026101602.md?raw'
import par_0_1_9_beta_2026101602_sv from './2026-10-16-par-0.1.9-beta.2026101602.sv.md?raw'
import par_0_1_9_beta_2026100801 from './2026-10-08-par-0.1.9-beta.2026100801.md?raw'
import par_0_1_9_beta_2026100202 from './2026-10-02-par-0.1.9-beta.2026100202.md?raw'
import par_0_1_9_beta_2026092401 from './2026-09-25-par-0.1.9-beta.2026092401.md?raw'
import par_0_1_9_beta_2026091803 from './2026-09-18-par-0.1.9-beta.2026091803.md?raw'
import par_0_1_9_beta_2026091802 from './2026-09-18-par-0.1.9-beta.2026091802.md?raw'
import par_0_1_9_beta_2026091601 from './2026-09-16-par-0.1.9-beta.2026091601.md?raw'
import par_0_1_9_beta_2026091401 from './2026-09-14-par-0.1.9-beta.2026091401.md?raw'
import par_0_1_8_beta_2026091002 from './2026-09-11-par-0.1.8-beta.2026091002.md?raw'
import par_0_1_5_beta_2026090807 from './2026-09-09-par-0.1.5-beta.2026090807.md?raw'
import par_0_1_3_beta_2026090601 from './2026-09-06-par-0.1.3-beta.2026090601.md?raw'
import par_0_1_2_beta_2026090301 from './2026-09-03-par-0.1.2-beta.2026090301.md?raw'
import par_0_1_1_beta_2026090301 from './2026-09-03-par-0.1.1-beta.2026090301.md?raw'
import par_0_1_0_beta_2026090102 from './2026-09-01-par-0.1.0-beta.2026090102.md?raw'
import par_0_1_0_beta_2026090101 from './2026-09-01-par-0.1.0-beta.2026090101.md?raw'

import launch from './2026-08-23-launch.md?raw'
import beta from './2026-08-20-beta.md?raw'

const posts = [
  {
    slug: 'par-0.1.9-beta.2026123103',
    date: '2026-12-31',
    title: 'Pär v0.1.9-beta.2026123103',
    raw: par_0_1_9_beta_2026123103,
    rawSv: par_0_1_9_beta_2026123103_sv,
  },
  {
    slug: 'par-0.1.9-beta.2026123102',
    date: '2026-12-31',
    title: 'Pär v0.1.9-beta.2026123102',
    raw: par_0_1_9_beta_2026123102,
    rawSv: par_0_1_9_beta_2026123102_sv,
  },
  {
    slug: 'par-0.1.9-beta.2026122902',
    date: '2026-12-30',
    title: 'Pär v0.1.9-beta.2026122902',
    raw: par_0_1_9_beta_2026122902,
    rawSv: par_0_1_9_beta_2026122902_sv,
  },
  {
    slug: 'par-0.1.9-beta.2026101602',
    date: '2026-10-16',
    title: 'Pär v0.1.9-beta.2026101602',
    raw: par_0_1_9_beta_2026101602,
    rawSv: par_0_1_9_beta_2026101602_sv,
  },
  {
    slug: 'par-0.1.9-beta.2026100801',
    date: '2026-10-08',
    title: 'Pär v0.1.9-beta.2026100801',
    raw: par_0_1_9_beta_2026100801,
  },
  {
    slug: 'par-0.1.9-beta.2026100202',
    date: '2026-10-02',
    title: 'Pär v0.1.9-beta.2026100202',
    raw: par_0_1_9_beta_2026100202,
  },
  {
    slug: 'par-0.1.9-beta.2026092401',
    date: '2026-09-25',
    title: 'Pär v0.1.9-beta.2026092401',
    raw: par_0_1_9_beta_2026092401,
  },
  {
    slug: 'par-0.1.9-beta.2026091803',
    date: '2026-09-18',
    title: 'Pär v0.1.9-beta.2026091803',
    raw: par_0_1_9_beta_2026091803,
  },
  {
    slug: 'par-0.1.9-beta.2026091802',
    date: '2026-09-18',
    title: 'Pär v0.1.9-beta.2026091802',
    raw: par_0_1_9_beta_2026091802,
  },
  {
    slug: 'par-0.1.9-beta.2026091601',
    date: '2026-09-16',
    title: 'Pär v0.1.9-beta.2026091601',
    raw: par_0_1_9_beta_2026091601,
  },
  {
    slug: 'par-0.1.9-beta.2026091401',
    date: '2026-09-14',
    title: 'Pär v0.1.9-beta.2026091401',
    raw: par_0_1_9_beta_2026091401,
  },
  {
    slug: 'par-0.1.8-beta.2026091002',
    date: '2026-09-11',
    title: 'Pär v0.1.8-beta.2026091002',
    raw: par_0_1_8_beta_2026091002,
  },
  {
    slug: 'par-0.1.5-beta.2026090807',
    date: '2026-09-09',
    title: 'Pär v0.1.5-beta.2026090807',
    raw: par_0_1_5_beta_2026090807,
  },
  {
    slug: 'par-0.1.3-beta.2026090601',
    date: '2026-09-06',
    title: 'Pär v0.1.3-beta.2026090601',
    raw: par_0_1_3_beta_2026090601,
  },
  {
    slug: 'par-0.1.2-beta.2026090301',
    date: '2026-09-03',
    title: 'Pär v0.1.2-beta.2026090301',
    raw: par_0_1_2_beta_2026090301,
  },
  {
    slug: 'par-0.1.1-beta.2026090301',
    date: '2026-09-03',
    title: 'Pär v0.1.1-beta.2026090301',
    raw: par_0_1_1_beta_2026090301,
  },
  {
    slug: 'par-0.1.0-beta.2026090102',
    date: '2026-09-01',
    title: 'Pär v0.1.0-beta.2026090102',
    raw: par_0_1_0_beta_2026090102,
  },
  {
    slug: 'par-0.1.0-beta.2026090101',
    date: '2026-09-01',
    title: 'Pär v0.1.0-beta.2026090101',
    raw: par_0_1_0_beta_2026090101,
  },
  {
    slug: 'launch',
    date: '2026-08-23',
    title: 'Pär is live',
    raw: launch,
  },
  {
    slug: 'beta',
    date: '2026-08-20',
    title: 'Beta release',
    raw: beta,
  },
].sort((a, b) => b.date.localeCompare(a.date))

export function getChangelogPosts(lang = 'en') {
  return posts.map(({ raw, rawSv, ...post }) => {
    const swedish = lang === 'sv' && Boolean(rawSv)
    return {
      ...post,
      lang: swedish ? 'sv' : 'en',
      // Post titles are already <h2>, so body headings start at <h3>.
      html: demoteHeadings(marked.parse(swedish ? rawSv : raw), 2),
    }
  })
}
