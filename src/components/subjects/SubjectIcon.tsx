import React from 'react';
import {
  Activity,
  Apple,
  Bandage,
  BookOpen,
  BriefcaseMedical,
  ClipboardList,
  FlaskConical,
  GraduationCap,
  Heart,
  HeartPulse,
  Lightbulb,
  PersonStanding,
} from 'lucide-react';
import { getProjectColor } from '../../lib/constants';
import type { ProjectColorId, ProjectIconId } from '../../types/models';

export function renderProjectLucideIcon(icon: ProjectIconId, className = 'w-5 h-5', color?: string) {
  const props = { className, strokeWidth: 2, style: color ? { color } : undefined };
  switch (icon) {
    case 'body':
      return <PersonStanding {...props} />;
    case 'pulse':
      return <Activity {...props} />;
    case 'medkit':
      return <BriefcaseMedical {...props} />;
    case 'book':
      return <BookOpen {...props} />;
    case 'bandage':
      return <Bandage {...props} />;
    case 'heart':
      return <Heart {...props} />;
    case 'flask':
      return <FlaskConical {...props} />;
    case 'graduation':
      return <GraduationCap {...props} />;
    case 'clipboard':
      return <ClipboardList {...props} />;
    case 'heartPulse':
      return <HeartPulse {...props} />;
    case 'apple':
      return <Apple {...props} />;
    case 'lightbulb':
    default:
      return <Lightbulb {...props} />;
  }
}

interface SubjectIconProps {
  icon: ProjectIconId;
  color: ProjectColorId;
  size?: 'sm' | 'md' | 'lg' | 'xl';
  className?: string;
}

export const SubjectIcon: React.FC<SubjectIconProps> = ({
  icon,
  color,
  size = 'md',
  className = '',
}) => {
  const col = getProjectColor(color);
  const boxCls =
    size === 'sm'
      ? 'w-9 h-9 rounded-xl'
      : size === 'lg'
        ? 'w-12 h-12 rounded-2xl'
        : size === 'xl'
          ? 'w-16 h-16 rounded-[20px]'
          : 'w-11 h-11 rounded-[14px]';
  const iconCls =
    size === 'sm'
      ? 'w-4 h-4'
      : size === 'lg'
        ? 'w-6 h-6'
        : size === 'xl'
          ? 'w-8 h-8'
          : 'w-5 h-5';

  return (
    <div
      className={`shrink-0 flex items-center justify-center border ${boxCls} ${className}`}
      style={{
        backgroundColor: col.tileBg,
        borderColor: `${col.hex}33`,
      }}
    >
      {renderProjectLucideIcon(icon, iconCls, col.hex)}
    </div>
  );
};
