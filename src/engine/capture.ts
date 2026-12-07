/**
 * Gets the tab's MediaStream from a chrome.tabCapture streamId.
 * Called in the offscreen document.
 */
export async function captureTabStream(streamId: string): Promise<MediaStream> {
  // `mandatory` with chromeMediaSource: 'tab' is not in the DOM typings.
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
