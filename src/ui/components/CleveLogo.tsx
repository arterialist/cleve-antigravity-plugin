import React from 'react';

interface CleveLogoProps {
  size?: number;
  className?: string;
}

/**
 * Official Cleve sunshine-yellow (`#FBC627`) mascot icon matching `assets/logo.svg`.
 */
export const CleveLogo: React.FC<CleveLogoProps> = ({ size = 24, className }) => (
  <svg
    width={size}
    height={size}
    viewBox="0 0 128 128"
    fill="none"
    xmlns="http://www.w3.org/2000/svg"
    className={className}
    aria-hidden="true"
  >
    <g transform="translate(12.66 20.36) scale(0.2336)">
      <path
        d="M219.074 0.449219C181.629 0.449219 138.835 46.9036 138.835 46.9036C138.835 46.9036 130.107 35.9235 106.457 36.205C82.8078 36.4866 38.3242 71.9608 20.8687 113.911C3.41307 155.86 0.597656 182.044 0.597656 207.945C0.597656 233.847 9.32545 305.922 63.663 336.047C118.001 366.172 173.746 373.21 218.511 373.21C263.276 373.21 325.497 365.609 379.271 336.047C433.046 306.485 438.958 243.983 438.958 207.945C438.958 171.908 430.793 147.414 416.998 113.911C403.202 80.4071 358.437 36.205 335.914 36.4866C313.39 36.7681 300.44 46.9036 300.44 46.9036C300.44 46.9036 256.519 0.449219 219.074 0.449219Z"
        fill="#FBC627"
        stroke="#C98F11"
        strokeWidth="6"
        strokeLinejoin="round"
      />
      <ellipse
        cx="89.5665"
        cy="176.131"
        rx="64.1915"
        ry="83.3363"
        fill="#FFFFFF"
        stroke="#E2A918"
        strokeWidth="3.5"
      />
      <ellipse
        cx="349.711"
        cy="176.131"
        rx="64.1915"
        ry="83.3363"
        fill="#FFFFFF"
        stroke="#E2A918"
        strokeWidth="3.5"
      />
      <ellipse cx="95.9452" cy="175.811" rx="43.6288" ry="53.4147" fill="#191715" />
      <ellipse cx="342.096" cy="176.134" rx="43.6289" ry="53.4148" fill="#191715" />
      <ellipse
        cx="241.955"
        cy="257.502"
        rx="9.85396"
        ry="4.65437"
        transform="rotate(-30 241.955 257.502)"
        fill="#191715"
      />
      <ellipse
        cx="9.85396"
        cy="4.65437"
        rx="9.85396"
        ry="4.65437"
        transform="matrix(-0.866025 -0.5 -0.5 0.866025 208.139 258.398)"
        fill="#191715"
      />
    </g>
  </svg>
);
