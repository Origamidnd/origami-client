import getSystem from '@/utils/get-system'
const OS = getSystem()

// default theme setting
export const defaultTheme = {
  primary_color: '#B94E14',
  secondary_color: '#1E1B18',
  primary_text: '#1E1B18',
  secondary_text: '#5C554D',
  info_color: '#3A4C7E',
  error_color: '#A12E28',
  // Text tones of design A3: warnings are olive, so they never read as the orange accent.
  warning_color: '#6B5600',
  success_color: '#2C6838',
  background_color: '#F2EEE6',
  font_family: `'Golos Text', -apple-system, BlinkMacSystemFont,"Microsoft YaHei UI", "Microsoft YaHei", Roboto, "Helvetica Neue", Arial, sans-serif, "Apple Color Emoji"${
    OS === 'windows' ? ', twemoji mozilla' : ''
  }`,
}

// dark mode
export const defaultDarkTheme = {
  ...defaultTheme,
  primary_color: '#F08A48',
  secondary_color: '#ADA59A',
  primary_text: '#EFEAE2',
  background_color: '#1B1916',
  secondary_text: '#ADA59A',
  info_color: '#8497CC',
  error_color: '#EF9184',
  warning_color: '#E2C65A',
  success_color: '#88C893',
}
