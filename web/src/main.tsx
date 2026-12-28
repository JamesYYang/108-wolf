import ReactDOM from 'react-dom/client';
import { App } from './App';
import './styles.css';

// 不用 React.StrictMode：避免开发环境下 effect 双执行导致 WS 连两次
ReactDOM.createRoot(document.getElementById('root')!).render(<App />);
