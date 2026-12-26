import {useState} from "react";

export function FocusToggle() {
  const [active,setActive] = useState(false);
  return <button type="button" className="ac-focus" aria-pressed={active}
    onClick={()=>setActive(!active)}>{active ? "Exit focus" : "Focus mode"}</button>;
}
