import React from 'react';
type Props=React.ButtonHTMLAttributes<HTMLButtonElement> & {variant?:'primary'|'secondary'};
export function Button({variant='secondary',className='',...props}:Props) {
  return <button className={(variant==='primary'?'primary ':'')+className} {...props}/>;
}
