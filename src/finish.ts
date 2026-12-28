/** Draws the grain that dialogs arrive through and gives buttons the pointer's position.
    finish.css uses both. Without this file everything still shows, only plainer. */
const buttons = '.btn, .work-button, .work-icon-button'
const steps = 8

function light(event: PointerEvent) {
  const button = event.target instanceof Element && event.target.closest<HTMLElement>(buttons)
  if (!button) return
  const box = button.getBoundingClientRect()
  button.style.setProperty('--light-x', Math.round(event.clientX - box.left) + 'px')
  button.style.setProperty('--light-y', Math.round(event.clientY - box.top) + 'px')
}

function drawGrain() {
  const size = 72
  const canvas = document.createElement('canvas')
  canvas.width = canvas.height = size
  const context = canvas.getContext('2d')
  if (!context) return
  const noise = Float32Array.from({ length: size * size }, Math.random)
  for (let step = 0; step < steps; step++) {
    const image = context.createImageData(size, size)
    const shown = ((step + 0.6) / steps) ** 1.25
    noise.forEach((value, i) => {
      image.data[i * 4 + 3] = value < shown ? 255 : 0
    })
    context.putImageData(image, 0, 0)
    const url = canvas.toDataURL()
    document.documentElement.style.setProperty('--grain-' + step, `url(${url})`)
    // Decoded ahead of time, so the first dialog doesn't flash.
    new Image().src = url
  }
}

export function startFinish() {
  document.addEventListener('pointermove', light, { passive: true })
  document.addEventListener('pointerdown', light, { passive: true, capture: true })
  if (!matchMedia('(prefers-reduced-motion: reduce)').matches) drawGrain()
}
