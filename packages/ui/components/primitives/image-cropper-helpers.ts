interface ImageLike {
  addEventListener: (type: "load" | "error", listener: () => void) => void;
  src: string;
}

type ImageFactory = () => ImageLike;

function createBrowserImage(): ImageLike {
  return new Image();
}

export function preloadImageSource(
  source: string,
  createImage: ImageFactory = createBrowserImage,
) {
  return new Promise<void>((resolve, reject) => {
    const image = createImage();

    image.addEventListener("load", () => {
      resolve();
    });
    image.addEventListener("error", () => {
      reject(new Error("Failed to load image"));
    });

    image.src = source;
  });
}

export function shouldDisplayCropperPreloadFailure({
  cropperHasLoaded,
  loadAttempt,
  activeLoadAttempt,
}: {
  cropperHasLoaded: boolean;
  loadAttempt: number;
  activeLoadAttempt: number;
}) {
  return !cropperHasLoaded && loadAttempt === activeLoadAttempt;
}
