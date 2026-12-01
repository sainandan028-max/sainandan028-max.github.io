import { BrowserRouter, Routes, Route, Navigate } from 'react-router-dom';
import { SenderPage } from './pages/Sender';
import { AdminPage } from './pages/Admin';

export function App() {
  return (
    <BrowserRouter>
      <Routes>
        <Route path="/" element={<SenderPage />} />
        <Route path="/admin" element={<AdminPage />} />
        <Route path="*" element={<Navigate to="/" replace />} />
      </Routes>
    </BrowserRouter>
  );
}

export default App;
