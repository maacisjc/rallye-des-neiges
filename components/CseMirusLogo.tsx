interface CseMirusLogoProps {
  variant?: 'hero' | 'compact' | 'admin';
  className?: string;
}

export default function CseMirusLogo({
  variant = 'compact',
  className = '',
}: CseMirusLogoProps) {
  if (variant === 'hero') {
    return (
      <svg
        viewBox="0 0 260 132"
        className={className || 'w-40 h-auto drop-shadow-[0_4px_10px_rgba(0,0,0,0.28)]'}
        role="img"
        aria-label="Logo CSE Animations"
      >
        <polygon
          points="130,6 248,66 130,126 12,66"
          fill="#0E0E0E"
          stroke="#FFFFFF"
          strokeWidth="3.5"
        />
        <polygon
          points="130,15 234,66 130,117 26,66"
          fill="none"
          stroke="#FFFFFF"
          strokeWidth="2"
        />
        <text
          x="128"
          y="80"
          textAnchor="middle"
          fill="#FFFFFF"
          fontFamily="Georgia, 'Times New Roman', serif"
          fontStyle="italic"
          fontWeight="700"
          fontSize="44"
          letterSpacing="2"
        >
          CSE
        </text>
        <g transform="translate(178, 92) rotate(-22)">
          <text
            x="0"
            y="0"
            textAnchor="middle"
            fontFamily="Georgia, 'Times New Roman', serif"
            fontStyle="italic"
            fontWeight="700"
            fontSize="24"
            stroke="#FFFFFF"
            strokeWidth="5.5"
            strokeLinejoin="round"
            paintOrder="stroke"
            fill="#FF3B00"
          >
            Animations
          </text>
        </g>
      </svg>
    );
  }

  const fill = variant === 'admin' ? '#FF3B00' : '#0E0E0E';

  return (
    <svg
      viewBox="0 0 80 44"
      className={className || 'w-11 h-7 shrink-0'}
      role="img"
      aria-label="Logo CSE Animations"
    >
      <polygon points="40,2 78,22 40,42 2,22" fill={fill} />
      <polygon
        points="40,6 71,22 40,38 9,22"
        fill="none"
        stroke="#FFFFFF"
        strokeWidth="1.5"
      />
      <text
        x="40"
        y="27"
        textAnchor="middle"
        fill="#FFFFFF"
        fontFamily="Georgia, 'Times New Roman', serif"
        fontStyle="italic"
        fontWeight="700"
        fontSize="14"
      >
        CSE
      </text>
    </svg>
  );
}
