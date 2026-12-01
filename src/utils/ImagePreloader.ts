import type { ImageData, LottieAsset } from '@/types'

import { loadData } from '@/utils/DataManager'
import { RendererType } from '@/utils/enums'
import {
  IS_SERVER,
  NAMESPACE_X_LINK,
} from '@/utils/helpers/constants'
import { createTag } from '@/utils/helpers/htmlElements'
import { createNS } from '@/utils/helpers/svgElements'

/** Same total wait as the previous 500 × 50 ms poll. */
const maxImageWaitTime = 25_000

export class ImagePreloader {
  assetsPath = ''
  images: ImageData[] = []
  imagesLoadedCb: null | ((images: ImageData[] | null) => void) = null
  loadedAssets = 0
  loadedFootagesCount = 0
  path = ''
  totalFootages = 0
  totalImages = 0
  /** Preloaded SVG images already handed to a layer */
  private _adoptedImages = new WeakSet<SVGImageElement>()
  private _createImageData?: (assetData: LottieAsset) => ImageData | undefined
  private _elementHelper?: undefined | SVGElement
  private _footageLoaded
  private _hasNotified = false
  private _imageLoaded
  /** True while loadAssets is still counting assets */
  private _isRegistering = false
  /** One fallback timer per image still waiting for load/error. */
  private _pendingTimeouts = new Set<ReturnType<typeof setTimeout>>()
  /** Off-DOM SVG used to decode SVG images without polluting animation `defs` (filters). */
  private _preloadHost: SVGSVGElement | null = null

  private proxyImage: HTMLCanvasElement | null

  constructor() {
    this._imageLoaded = this.imageLoaded.bind(this)
    this._footageLoaded = this.footageLoaded.bind(this)
    this.createFootageData = this.createFootageData.bind(this)
    this.proxyImage = this._createProxyImage()
  }

  /**
   * Hand a preloaded SVG image to a layer. A node can only have one parent,
   * so the first layer gets the preloaded node and later layers using the
   * same asset get a clone.
   */
  public adoptSvgImage(assetData: null | LottieAsset) {
    const img = this.getAsset(assetData)

    if (!img
      || typeof SVGImageElement === 'undefined'
      || !(img instanceof SVGImageElement)) {
      return null
    }

    if (this._adoptedImages.has(img)) {
      return img.cloneNode(true) as SVGImageElement
    }

    this._adoptedImages.add(img)

    return img
  }

  public createFootageData(data: LottieAsset) {
    const obj: ImageData = {
      assetData: data,
      img: null,
    }
    const path = this.getAssetsPath(
      data,
      this.assetsPath,
      this.path
    )

    loadData(
      path,
      (footageData: unknown) => {
        if (footageData) {
          obj.img = footageData as SVGElement
        }
        this._footageLoaded()
      },
      () => {
        this._footageLoaded()
      }
    )

    return obj
  }

  public createImageData(assetData: LottieAsset) {
    const path = this.getAssetsPath(
        assetData,
        this.assetsPath,
        this.path
      ),

      img = createNS<SVGImageElement>('image'),
      obj: ImageData = {
        assetData,
        img,
      }

    // Intrinsic size helps Firefox decode before the layer mounts.
    if (assetData.w) {
      img.setAttribute('width', `${assetData.w}`)
    }
    if (assetData.h) {
      img.setAttribute('height', `${assetData.h}`)
    }
    img.setAttributeNS(
      NAMESPACE_X_LINK,
      'href',
      path
    )

    // Append as a rendered child of the private host (not <defs>) so the
    // browser actually decodes the bitmap. Avoid the live animation defs —
    // dumping images there breaks SVG filter stacks.
    if (this._elementHelper?.append) {
      this._elementHelper.append(img)
    }
    else {
      this._elementHelper?.appendChild(img)
    }

    this._awaitSvgImageReady(
      img,
      this._imageLoaded,
      () => {
        if (this.proxyImage) {
          obj.img = this.proxyImage
        }
        this._imageLoaded()
      }
    )

    return obj
  }

  public destroy() {
    for (const timeout of this._pendingTimeouts) {
      clearTimeout(timeout)
    }
    this._pendingTimeouts.clear()

    this.imagesLoadedCb = null
    this.cleanupElementHelper()
    this.destroyPreloadHost()
    this.images.length = 0
  }

  public footageLoaded() {
    this.loadedFootagesCount++
    this.notifyIfComplete()
  }

  public getAsset(assetData: null | LottieAsset) {
    let i = 0
    const { length } = this.images

    while (i < length) {
      if (this.images[i]?.assetData === assetData) {
        return this.images[i]?.img ?? null
      }
      i++
    }

    return null
  }

  public imageLoaded() {
    this.loadedAssets++
    this.notifyIfComplete()
  }

  public loadAssets(assets: LottieAsset[], cb: ImagePreloader['imagesLoadedCb']) {
    this.imagesLoadedCb = cb
    this._hasNotified = false
    this._isRegistering = true

    for (let i = 0; i < assets.length; i++) {
      if (assets[i]?.layers) {
        continue
      }
      if ((!assets[i]?.t || assets[i]?.t === 'seq') && this._createImageData) {
        this.totalImages++
        const imageData = this._createImageData(assets[i])

        if (imageData) {
          this.images.push(imageData)
        }

        continue
      }

      if (Number(assets[i]?.t) === 3) {
        this.totalFootages++
        this.images.push(this.createFootageData(assets[i]))
      }
    }

    // With no images or footages nothing will ever increment the counters,
    // so report completion right away (fires the LoadedImages callback).
    this._isRegistering = false
    this.notifyIfComplete()
  }

  public loadedFootages() {
    return this.totalFootages === this.loadedFootagesCount
  }

  public loadedImages() {
    return this.totalImages === this.loadedAssets
  }

  public setAssetsPath(path?: string) {
    this.assetsPath = path || ''
  }

  public setCacheType(type: RendererType, _elementHelper?: SVGElement) {
    if (type === RendererType.SVG) {
      // Intentionally ignore the animation's live <defs> — filters live there.
      this._elementHelper = this.ensurePreloadHost()
      this._createImageData = this.createImageData.bind(this)
    }
    else {
      this._createImageData = this.createImgData.bind(this)
    }
  }

  public setPath(path?: string) {
    this.path = path || ''
  }

  /**
   * Wait until the SVGImageElement itself is paint-ready.
   * Decoding a separate HTMLImageElement does not warm Firefox's SVG image
   * decoder, so we force-decode this element via drawImage / getBBox.
   */
  private _awaitSvgImageReady(
    img: SVGImageElement,
    onReady: () => void,
    onError: () => void
  ) {
    if (IS_SERVER) {
      onReady()

      return
    }

    let isSettled = false,
      fallback: ReturnType<typeof setTimeout> | undefined = undefined

    const settle = (cb: () => void) => {
      if (isSettled) {
        return
      }
      isSettled = true
      clearTimeout(fallback)
      if (fallback !== undefined) {
        this._pendingTimeouts.delete(fallback)
      }
      cb()
    }

    // Never block the animation on an image that neither loads nor errors.
    fallback = setTimeout(() => {
      settle(onReady)
    }, maxImageWaitTime)
    this._pendingTimeouts.add(fallback)

    const tryForceDecode = () => {
      try {
        const ctx = createTag<HTMLCanvasElement>('canvas').getContext('2d')

        // Sync-decode path used by canvas; succeeds once the SVG image has data.
        ctx?.drawImage(
          img,
          0,
          0,
          1,
          1
        )
      }
      catch {
        // The image did load; failing to pre-decode only risks a flicker.
      }

      settle(onReady)
    }

    img.addEventListener(
      'load',
      () => {
        tryForceDecode()
      },
      { once: true }
    )
    img.addEventListener(
      'error',
      () => {
        settle(onError)
      },
      { once: true }
    )

    // Data URIs often finish before listeners attach — try immediately.
    tryForceDecode()
  }

  private _createProxyImage() {
    if (IS_SERVER) {
      return null
    }
    const canvas = createTag<HTMLCanvasElement>(RendererType.Canvas)

    canvas.width = 1
    canvas.height = 1
    const ctx = canvas.getContext('2d')

    if (ctx) {
      ctx.fillStyle = 'rgba(0,0,0,0)'
      ctx.fillRect(
        0,
        0,
        1,
        1
      )
    }

    return canvas
  }

  /**
   * Remove preload images still attached to the private host.
   * Adopted images are moved into layers before this runs.
   */
  private cleanupElementHelper() {
    const helper = this._elementHelper

    if (!helper) {
      return
    }

    for (let i = 0; i < this.images.length; i++) {
      const img = this.images[i]?.img

      if (img
        && typeof SVGImageElement !== 'undefined'
        && img instanceof SVGImageElement
        && img.parentNode === helper) {
        helper.removeChild(img)
      }
    }
  }

  private createImgData(assetData: LottieAsset) {
    const path = this.getAssetsPath(
      assetData,
      this.assetsPath,
      this.path
    )
    const img = createTag<HTMLImageElement>('img'),
      obj: ImageData = {
        assetData,
        img,
      }

    img.crossOrigin = 'anonymous'

    let isSettled = false
    const settle = () => {
      if (isSettled) {
        return
      }
      isSettled = true
      this._imageLoaded()
    }
    const onLoad = () => {
      if (typeof img.decode === 'function') {
        img.decode()
          .then(() => {
            settle()
          })
          .catch(() => {
            settle()
          })

        return
      }
      settle()
    }

    img.addEventListener(
      'load',
      onLoad,
      false
    )
    img.addEventListener(
      'error',
      () => {
        if (this.proxyImage) {
          obj.img = this.proxyImage
        }

        settle()
      },
      false
    )
    img.src = path

    if (img.complete) {
      if (img.naturalWidth > 0) {
        onLoad()
      }
      else {
        if (this.proxyImage) {
          obj.img = this.proxyImage
        }
        settle()
      }
    }

    return obj
  }

  private destroyPreloadHost() {
    this._preloadHost?.remove()
    this._preloadHost = null
    this._elementHelper = undefined
  }

  /**
   * Private 1×1 SVG in the document. Images are direct children (not in
   * <defs>) so browsers decode them; opacity:0 avoids flash. Must not use
   * display:none — Firefox skips decoding those images.
   */
  private ensurePreloadHost(): SVGElement {
    if (this._elementHelper) {
      return this._elementHelper
    }

    if (IS_SERVER) {
      this._elementHelper = createNS('g')

      return this._elementHelper
    }

    const svg = createNS<SVGSVGElement>('svg')

    svg.setAttribute('aria-hidden', 'true')
    svg.setAttribute('width', '1')
    svg.setAttribute('height', '1')
    svg.style.cssText
      = 'position:absolute;left:0;top:0;width:1px;height:1px;overflow:hidden;opacity:0;pointer-events:none'

    document.documentElement.appendChild(svg)
    this._preloadHost = svg
    this._elementHelper = svg

    return svg
  }

  private getAssetsPath(
    assetData: LottieAsset,
    assetsPath: string,
    originalPath: string
  ): string {
    if (assetData.e) {
      return assetData.p ?? ''
    }

    if (assetsPath) {
      let imagePath = assetData.p

      if (imagePath?.indexOf('images/') !== -1) {
        imagePath = imagePath?.split('/')[1]
      }

      return `${assetsPath}${imagePath ?? ''}`
    }
    let path = originalPath

    path += assetData.u ?? ''
    path += assetData.p ?? ''

    return path
  }

  private notifyIfComplete() {
    if (this._isRegistering
      || this._hasNotified
      || this.loadedAssets !== this.totalImages
      || this.loadedFootagesCount !== this.totalFootages
      || !this.imagesLoadedCb) {
      return
    }

    const cb = this.imagesLoadedCb

    this._hasNotified = true
    // Let ImageElement adopt preloaded nodes first, then detach leftovers.
    cb(null)
    this.cleanupElementHelper()
    if (this._preloadHost && !this._preloadHost.hasChildNodes()) {
      this.destroyPreloadHost()
    }
  }
}
