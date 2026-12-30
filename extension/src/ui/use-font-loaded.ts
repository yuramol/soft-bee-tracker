import { useEffect, useState } from 'react';

const FONTS = ['400 14px Fixel', '600 14px Fixel'];

/**
 * True once the text has its final width. Nothing asks for the font before there is text to show, and text
 * measured or shown without it would jump. Also true when the font fails to load.
 */
export function useFontLoaded(): boolean {
  const [isLoaded, setIsLoaded] = useState(false);

  useEffect(() => {
    let isCurrent = true;

    function handleSettled() {
      if (isCurrent) {
        setIsLoaded(true);
      }
    }

    void Promise.all(FONTS.map((font) => document.fonts.load(font))).then(handleSettled, handleSettled);

    return () => {
      isCurrent = false;
    };
  }, []);

  return isLoaded;
}
