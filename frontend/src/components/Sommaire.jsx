import { useEffect, useRef, useState } from "react";

// Sommaire d'une page longue : une pastille par section, lue dans la page elle-même
// (les sections arrivent au fil du chargement, la liste suit). Il regarde le bloc où il est
// posé ; « selecteur » désigne les titres retenus.
export default function Sommaire({ selecteur = "h2.titre-section", minimum = 3, className = "" }) {
  const ici = useRef(null);
  const [titres, setTitres] = useState([]);

  useEffect(() => {
    const el = ici.current?.parentElement;
    if (!el) return;
    let attente = 0;
    const lire = () => {
      attente = 0;
      const vus = [...el.querySelectorAll(selecteur)].map((h) => h.dataset.sommaire || h.firstChild?.textContent?.trim()).filter(Boolean);
      setTitres((avant) => (avant.join("|") === vus.join("|") ? avant : vus));
    };
    const obs = new MutationObserver(() => { if (!attente) attente = setTimeout(lire, 150); });
    obs.observe(el, { childList: true, subtree: true });
    lire();
    return () => { obs.disconnect(); clearTimeout(attente); };
  }, [selecteur]);

  const aller = (i) => {
    const h = ici.current?.parentElement?.querySelectorAll(selecteur)[i];
    if (!h) return;
    h.style.scrollMarginTop = "calc(var(--haut-lisible, 0px) + 76px)";
    h.scrollIntoView({ behavior: "smooth", block: "start" });
  };
  return (
    <nav ref={ici} aria-label="Sections de la page" className={`no-print empty:hidden flex gap-2 overflow-x-auto scrollbar-hide -mx-4 px-4 md:mx-0 md:px-0 md:flex-wrap ${className}`}>
      {titres.length >= minimum && titres.map((t, i) => (
        <button key={`${t}-${i}`} type="button" className="puce shrink-0 whitespace-nowrap" onClick={() => aller(i)}>{t}</button>
      ))}
    </nav>
  );
}
