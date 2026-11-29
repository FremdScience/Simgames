import { useEffect, useRef } from 'preact/hooks';
import { setGameHost } from './host';
import { dialog, screen } from './state';
import { MainMenu } from './screens/MainMenu';
import { NewGame } from './screens/NewGame';
import { Loading } from './screens/Loading';
import { Hud } from './hud/Hud';
import { SaveLoadWindow } from './windows/SaveLoad';
import { SettingsWindow } from './windows/Settings';
import { GameMenu } from './windows/GameMenu';
import { HelpWindow } from './windows/Help';
import { Gallery } from './windows/Gallery';
import { Toasts } from './hud/Toasts';
import { BudgetWindow } from './windows/Budget';
import { EndScreen } from './windows/EndScreen';
import { GraphsWindow } from './windows/Graphs';
import { CityHallWindow } from './windows/CityHall';

export function App() {
  const hostRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (hostRef.current) setGameHost(hostRef.current);
  }, []);
  const s = screen.value;
  const d = dialog.value;
  return (
    <>
      <div class="game-host" ref={hostRef} style={{ visibility: s === 'game' ? 'visible' : 'hidden' }} />
      {s === 'menu' && <MainMenu />}
      {s === 'newgame' && <NewGame />}
      {s === 'loading' && <Loading />}
      {s === 'game' && <Hud />}
      {d === 'save' && <SaveLoadWindow mode="save" />}
      {d === 'load' && <SaveLoadWindow mode="load" />}
      {d === 'settings' && <SettingsWindow />}
      {d === 'menu' && <GameMenu />}
      {d === 'help' && <HelpWindow />}
      {d === 'gallery' && <Gallery />}
      {d === 'budget' && <BudgetWindow />}
      {d === 'graphs' && <GraphsWindow />}
      {d === 'cityhall' && <CityHallWindow />}
      {s === 'game' && <EndScreen />}
      <Toasts />
    </>
  );
}
