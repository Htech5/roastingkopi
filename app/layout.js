import './globals.css';

export const metadata = {
  title: 'Roasting Kopi | Data Logger',
  description: 'Pantau suhu roasting dan riwayat pembacaan ESP32 serta atur speed motor DC.',
};

export default function Layout({ children }) {
  return <html lang="id"><body>{children}</body></html>;
}
