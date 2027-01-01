import './style.css';
import { LunarPoolGame } from './game';

const canvas = document.getElementById('game-canvas') as HTMLCanvasElement;
new LunarPoolGame(canvas);
