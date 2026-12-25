import { useEffect, useState } from 'react';

/** Counts the fonts' arrivals. Text on a canvas is drawn in another font until its own is here, and has to be drawn again. */
export function useFontsLoaded() {
  const [arrivals, setArrivals] = useState(0);
  useEffect(() => {
    const arrived = () => setArrivals((count) => count + 1);
    document.fonts.addEventListener('loadingdone', arrived);
    return () => document.fonts.removeEventListener('loadingdone', arrived);
  }, []);
  return arrivals;
}
