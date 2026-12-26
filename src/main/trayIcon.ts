import type { NativeImage } from 'electron';

/** 32x32 Notebook icon (from build/icons/32x32.png), embedded so packaged builds need no extra asset path. */
const COLOR_32_PNG =
  'iVBORw0KGgoAAAANSUhEUgAAACAAAAAgCAYAAABzenr0AAAEJ0lEQVR4AexWfWxTVRT/3a4rTkuyz7AhTEn8QplDYgI4R4xLVBIwwblsDjQGV/wAjbYQoyMa4ybGdAyNA2IHQWFrBwwNThQSErMxN5XgR1gwGBJChW1u1elguK7r857b3WvXa+vcy/QfXnLeOed37jm/3957u70W/M+XJiCzbPXM7HJHTU65o437wZyVDsOMRWZUtGavrHBnlDx1bezfO04AX/RwcpKlizE4wXA39/bYhn+bR2awQgbmstlCJ2eUO8qiZygBVOCL9gEsFVN2sVQLg5e4MHYJAZmr1uTwYOsYNuXOAqOOXjURcV7AGg4/yR95GgHSUmw23LcgH88sux+uh5YLe21VKfZseA4vl64QucTjeeqlGdOSrXJsxDOWbrVY1lBioRsDFpGXlnd9Lo65q7DLuRYby4oVmeOBItybPw/rli9VWDxywqmXZrTXVOPW3FlyvPCSUwgwgPmIutwVjyEnPfIp+PsC6Dh1Wlhg8KJY5e/rF7nE43k/76WGmelpeGv1oxQqk5xCAGNshqykXnM16AlQ7m4+iIUvvITiarewTi6E8MbP20Uu8Xieems/bKEWLLhhDuwpV4mYbpJTCCBA2uysTBlib1uHiicbNLV+oVqvy8pSsQw0AdakJFnD5WBQxZMNhoaHVWuy9a/ZEtQEyMJEfLrdjh3PP43myvWa7V7/LG6ZrW182lhTAm6fk4uld96BxXNv0qxofh6K8vM0wljAlICOH07jld1NqDnwsWave/fD19oey6flpgQMj4RQf/ioRk6Ctn1yBIHfBzXCWMCUABo2l7/n2FeQnRbZQ6j+T2ZKwMKbb8TRTa9qH2B7TRVs1pjtN44SUwLOdPfg0+PfaLuil29UwVAoDuV42JSAfv6On9iyTdsVN37gHc+SIDMlIMHcCZeuCNCewEjUx0OHkgk/yzgLU6bZVCU0OqpiGWgCfuoPyBpKChereLJB6ZIC1Xr25z4Vy0ATMHBpCN+fPSfqG4ofRGftG+r/fBHf86lQfk+Bwv7uh0hiX23ZBOeKZdSC4z+ewcXLf4g4+iYE8NPJl9Gg67330Tvwm4By+flA7nQZ0+0CozODxBL5WZkZYv2FX37Fizv3iFjeJKcU8K0skO8658ddzko8vrkO1b4Daq9/5+AhHPr6hMppz09kVb5mMaPAVYlT/vM0Whkz0EmJEIBQ+F0DxiUCpNFh5MiJ71DX8pkifHPvR6h4e7vKE5FTbWvLYdAM+tGSc8f8kGHAQ7EQ0Nu04yQMto6A/8I4+doer6eLuIQACnoaPbvCBh4BjAHKp8aMAQNGCXHJ+UoAAb2NHl8waJ3HhdRyIW1caeQcTsVJmphh4Bj3m0dGw7f1NNTvjx41TgAVAvu2n+dCnN0N9Uu40undDR5mxsSMRk8h965+384LxBFtfwIAAP//onKIFwAAAAZJREFUAwBOTCdflTjOxAAAAABJRU5ErkJggg==';

/** Monochrome black-on-transparent Notebook desk mark for macOS menu bar template icons (16x16 and 32x32). */
const TEMPLATE_16_PNG =
  'iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAYAAAAf8/9hAAAAM0lEQVR4nGNgGGzgP5EYr2ZkPjHqcGrAaRPdDcDm/yHshYFxAUkGUJSQGLBEGUlJeWAAAIdNPMRR60I2AAAAAElFTkSuQmCC';
const TEMPLATE_32_PNG =
  'iVBORw0KGgoAAAANSUhEUgAAACAAAAAgCAYAAABzenr0AAAAVklEQVR4nO3VQQoAIAhEUe9/6TqBNGqQTvOhVRhvUWSmlN+6vOYAToPRA8OQNoDsfnlOgHEA9PnxAtAE4AWgnw8vAE2AeYDyZQLP6wfwBqsr3HOA+qMN/QbzDZItR5QAAAAASUVORK5CYII=';

export interface NativeImageFactory {
  createEmpty(): NativeImage;
  createFromBuffer(buffer: Buffer): NativeImage;
}

export function trayImage(nativeImage: NativeImageFactory, platform: NodeJS.Platform = process.platform): NativeImage {
  if (platform === 'darwin') {
    const img = nativeImage.createEmpty();
    img.addRepresentation({ scaleFactor: 1, width: 16, height: 16, buffer: Buffer.from(TEMPLATE_16_PNG, 'base64') });
    img.addRepresentation({ scaleFactor: 2, width: 32, height: 32, buffer: Buffer.from(TEMPLATE_32_PNG, 'base64') });
    img.setTemplateImage(true);
    return img;
  }
  return nativeImage.createFromBuffer(Buffer.from(COLOR_32_PNG, 'base64'));
}

export function notificationIcon(nativeImage: NativeImageFactory): NativeImage {
  return nativeImage.createFromBuffer(Buffer.from(COLOR_32_PNG, 'base64'));
}
