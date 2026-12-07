/**
 * Получение MediaStream вкладки по streamId из chrome.tabCapture.
 * Вызывается в Offscreen Document.
 */
export async function captureTabStream(streamId: string): Promise<MediaStream> {
  // `mandatory` с chromeMediaSource: 'tab' нет в DOM-типах.
  const constraints = {
    audio: {
      mandatory: {
        chromeMediaSource: 'tab',
        chromeMediaSourceId: streamId,
      },
    },
    video: false,
  } as unknown as MediaStreamConstraints;

  return navigator.mediaDevices.getUserMedia(constraints);
}
