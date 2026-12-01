import type { BezierLength, Vector2 } from '@/types'

import { BezierProperty } from '@/utils/enums'
import { createSizedArray } from '@/utils/helpers/arrays'
import { pointPool } from '@/utils/pooling/pointPool'

export class ShapePath {
  _length = 0
  _maxLength = 8
  c = false
  e?: ShapePath[]
  i: Vector2[]
  lengths: BezierLength[] = []
  o: Vector2[]
  s?: ShapePath[]
  v: Vector2[]
  get _type() {
    return 'ShapePath'
  }

  constructor() {
    this.v = createSizedArray(this._maxLength)
    this.o = createSizedArray(this._maxLength)
    this.i = createSizedArray(this._maxLength)
  }

  doubleArrayLength() {
    this.v = [...this.v, ...createSizedArray(this._maxLength)] as Vector2[]
    this.i = [...this.i, ...createSizedArray(this._maxLength)] as Vector2[]
    this.o = [...this.o, ...createSizedArray(this._maxLength)] as Vector2[]
    this._maxLength *= 2
  }

  length() {
    return this._length
  }

  setLength(len: number) {
    while (this._maxLength < len) {
      this.doubleArrayLength()
    }
    this._length = len
  }

  setPathData(closed: boolean, len: number) {
    this.c = closed
    this.setLength(len)
    let i = 0

    while (i < len) {
      this.v[i] = pointPool.newElement() as Vector2
      this.o[i] = pointPool.newElement() as Vector2
      this.i[i] = pointPool.newElement() as Vector2
      i++
    }
  }

  setTripleAt(
    vX: number,
    vY: number,
    oX: number,
    oY: number,
    iX: number,
    iY: number,
    pos: number,
    replace?: boolean
  ) {
    this.setXYAt(
      vX,
      vY,
      BezierProperty.Vertices,
      pos,
      replace
    )
    this.setXYAt(
      oX,
      oY,
      BezierProperty.OutTangents,
      pos,
      replace
    )
    this.setXYAt(
      iX,
      iY,
      BezierProperty.InTangents,
      pos,
      replace
    )
  }

  setXYAt(
    x: number,
    y: number,
    type: BezierProperty,
    pos: number,
    replace?: boolean
  ) {
    let arr: number[][]

    this._length = Math.max(this._length, pos + 1)
    if (this._length >= this._maxLength) {
      this.doubleArrayLength()
    }
    switch (type) {
      case BezierProperty.Vertices: {
        arr = this.v
        break
      }
      case BezierProperty.InTangents: {
        arr = this.i
        break
      }
      case BezierProperty.OutTangents: {
        arr = this.o
        break
      }
      default: {
        arr = []
        break
      }
    }
    if (!arr[pos] || !replace) {
      arr[pos] = pointPool.newElement() as Vector2
    }
    arr[pos][0] = x
    arr[pos][1] = y
  }

  toReversed() {
    const newPath = new ShapePath()

    newPath.setPathData(this.c, this._length)
    const vertices = this.v,
      outPoints = this.o,
      inPoints = this.i
    let init = 0

    if (this.c) {
      newPath.setTripleAt(
        vertices[0]?.[0] ?? 0,
        vertices[0]?.[1] ?? 0,
        inPoints[0]?.[0] ?? 0,
        inPoints[0]?.[1] ?? 0,
        outPoints[0]?.[0] ?? 0,
        outPoints[0]?.[1] ?? 0,
        0,
        false
      )
      init = 1
    }
    let cnt = this._length - 1

    for (let i = init; i < this._length; i++) {
      newPath.setTripleAt(
        vertices[cnt]?.[0] ?? 0,
        vertices[cnt]?.[1] ?? 0,
        inPoints[cnt]?.[0] ?? 0,
        inPoints[cnt]?.[1] ?? 0,
        outPoints[cnt]?.[0] ?? 0,
        outPoints[cnt]?.[1] ?? 0,
        i,
        false
      )
      cnt -= 1
    }

    return newPath
  }
}
