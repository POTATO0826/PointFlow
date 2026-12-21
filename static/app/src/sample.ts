/** Draws fictional screenshots for the documented SUP-7 case: Export has moved under More, and fails in Safari. */
function draw(paint: (c: CanvasRenderingContext2D, text: (s: string, x: number, y: number, size?: number, color?: string, weight?: number) => void) => void): string {
  const canvas = document.createElement('canvas');
  canvas.width = 1440;
  canvas.height = 860;
  const c = canvas.getContext('2d')!;
  c.fillStyle = '#f6f7f9';
  c.fillRect(0, 0, 1440, 860);
  paint(c, (s, x, y, size = 18, color = '#1f2a37', weight = 400) => {
    c.font = `${weight} ${size}px "Inter Variable", system-ui, sans-serif`;
    c.fillStyle = color;
    c.fillText(s, x, y);
  });
  const url = canvas.toDataURL('image/png');
  return url.slice(url.indexOf(',') + 1);
}
const box = (c: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, fill: string, r = 6) => {
  c.fillStyle = fill;
  c.beginPath();
  c.roundRect(x, y, w, h, r);
  c.fill();
};

export function sampleScreenshots() {
  const base = (c: CanvasRenderingContext2D, t: any) => {
    box(c, 0, 0, 1440, 64, '#17324d', 0);
    t('Northwind Reports', 32, 40, 20, '#fff', 600);
    t('Monthly revenue', 32, 128, 30, '#1f2a37', 600);
    t('November 2026', 32, 160, 17, '#64748b');
    for (const [i, label] of ['Filter', 'Share', 'More'].entries()) {
      box(c, 1130 + i * 96, 100, 84, 42, i === 2 ? '#dbe7f3' : '#fff');
      t(label, 1150 + i * 96, 127, 17, '#1f2a37', 500);
    }
    box(c, 32, 196, 1376, 620, '#fff', 8);
    const rows = [['Region', 'Orders', 'Revenue', 'Change'], ['North', '1,204', '$84,310', '+4.1%'], ['South', '986', '$61,002', '-1.8%'], ['East', '1,530', '$102,774', '+7.6%'], ['West', '742', '$49,915', '+0.9%'], ['Online', '3,118', '$188,240', '+12.3%']];
    rows.forEach((row, y) => row.forEach((cell, x) => t(cell, 64 + x * 330, 246 + y * 74, 18, y ? '#1f2a37' : '#64748b', y ? 400 : 600)));
  };
  return [
    {
      name: 'export-menu.png',
      base64: draw((c, t) => {
        base(c, t);
        c.shadowColor = 'rgba(15,30,50,.22)';
        c.shadowBlur = 24;
        box(c, 1186, 152, 222, 190, '#fff', 8);
        c.shadowBlur = 0;
        for (const [i, label] of ['Duplicate', 'Schedule', 'Export', 'Delete'].entries()) {
          if (label === 'Export') box(c, 1194, 162 + i * 44, 206, 40, '#eef4fa');
          t(label, 1212, 188 + i * 44, 17, label === 'Delete' ? '#b42318' : '#1f2a37', label === 'Export' ? 600 : 400);
        }
      }),
    },
    {
      name: 'safari-error.png',
      base64: draw((c, t) => {
        base(c, t);
        box(c, 440, 700, 560, 84, '#3b1d1d', 8);
        t('Download could not be started', 468, 736, 18, '#fff', 600);
        t('The file is not available. Try again later.', 468, 764, 16, '#f3cfcf');
      }),
    },
  ];
}
