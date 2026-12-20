import { useEffect, useRef } from 'react';
import { NeonCoastEngine } from './game/engine';

export default function App() {
  const hostRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const el = hostRef.current;
    if (!el) return;
    const engine = new NeonCoastEngine(el);
    return () => {
      engine.dispose();
    };
  }, []);

  return (
    <div className="w-screen h-screen flex items-center justify-center bg-[#090318] overflow-hidden">
      <div ref={hostRef} className="w-full h-full flex items-center justify-center" />
    </div>
  );
}
