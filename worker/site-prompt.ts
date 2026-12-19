import { editPrompt } from '../src/site-edit'
import { HttpError } from './http'

export function sitePrompt(context: unknown) {
  if (context === undefined) return
  try {
    return editPrompt(context)
  } catch {
    throw new HttpError(400, 'Check your selected page, colors and content lengths.')
  }
}
