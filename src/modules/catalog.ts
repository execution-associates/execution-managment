import weeklyReview from './weekly-review.json'
import { decodeModuleManifest } from './manifest'

export const declarativeCatalog = [decodeModuleManifest(weeklyReview)]
