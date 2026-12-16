// The F&B look on the phone, in Max Healthcare's colours: the logo's navy and teal on white, soft
// shadows in place of hard outlines, big type and thumb-sized buttons.
import Ionicons from '@expo/vector-icons/Ionicons';
import { router } from 'expo-router';
import { useState, type ComponentProps, type ReactNode } from 'react';
import {
  ActivityIndicator,
  Image,
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  View,
  type ViewStyle,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

export const colors = {
  /** The logo's teal (its star): accents on navy, never text on white. */
  accent: '#45C0BE',
  accentSoft: '#E4F6F5',
  bad: '#B42339',
  badSoft: '#FDECEE',
  border: '#E6EAF1',
  link: '#004084',
  muted: '#5E6A7E',
  /** Deep navy for the hero panels and the ringing screen. */
  navy: '#00264F',
  ok: '#0B7A55',
  okSoft: '#E4F5EC',
  page: '#F3F5F9',
  pending: '#9A4B05',
  pendingSoft: '#FFF2DF',
  /** The logo's navy. */
  primary: '#004084',
  primaryBorder: '#C9DAEE',
  primarySoft: '#EAF1FA',
  surface: '#FFFFFF',
  text: '#0B1A2E',
} as const;

/** A navy panel, lit from the top left (plain navy where gradients aren't drawn). */
export const navyPanel: ViewStyle = {
  backgroundColor: colors.navy,
  backgroundImage: 'linear-gradient(150deg, #0A4C93 0%, #00346A 55%, #00264F 100%)',
};

export const shadow = {
  card: { boxShadow: '0 1px 2px rgba(0, 38, 79, 0.05), 0 6px 18px rgba(0, 38, 79, 0.07)' },
  raised: { boxShadow: '0 12px 32px rgba(0, 38, 79, 0.22)' },
} satisfies Record<string, ViewStyle>;

export type IconName = ComponentProps<typeof Ionicons>['name'];

export function Icon({
  color = colors.text,
  name,
  size = 18,
}: {
  color?: string;
  name: IconName;
  size?: number;
}) {
  return (
    <Ionicons
      accessibilityElementsHidden
      color={color}
      importantForAccessibility="no"
      name={name}
      size={size}
    />
  );
}

// The portal's brand/max-logo.svg, drawn at 4x (168 × 58).
const MAX_LOGO = require('../assets/max-logo.png');

/** Max Healthcare's logo; on a navy panel it sits on a white tile, as in the portal. */
export function MaxLogo({ height = 28, onDark }: { height?: number; onDark?: boolean }) {
  const logo = (
    <Image
      accessibilityLabel="Max Healthcare"
      accessibilityRole="image"
      source={MAX_LOGO}
      style={{ height, width: (height * 168) / 58 }}
    />
  );

  return onDark ? <View style={styles.logoTile}>{logo}</View> : logo;
}

/** An icon on a soft rounded square: the lead of a card or row. */
export function IconTile({
  color = colors.primary,
  name,
  size = 44,
  tint = colors.primarySoft,
}: {
  color?: string;
  name: IconName;
  size?: number;
  tint?: string;
}) {
  return (
    <View
      style={[
        styles.tile,
        { backgroundColor: tint, borderRadius: size * 0.32, height: size, width: size },
      ]}
    >
      <Icon color={color} name={name} size={size * 0.48} />
    </View>
  );
}

type Variant = 'danger' | 'ghost' | 'onBlue' | 'outline' | 'primary' | 'soft' | 'white';

const buttonLooks: Record<Variant, { box: ViewStyle; text: string }> = {
  danger: { box: { backgroundColor: 'transparent' }, text: colors.bad },
  ghost: { box: { backgroundColor: 'transparent' }, text: colors.muted },
  /** A second button on a navy screen: a quiet white outline. */
  onBlue: {
    box: {
      backgroundColor: 'rgba(255,255,255,0.06)',
      borderColor: 'rgba(255,255,255,0.32)',
      borderWidth: 1,
    },
    text: '#FFFFFF',
  },
  outline: {
    box: { backgroundColor: colors.surface, borderColor: colors.border, borderWidth: 1 },
    text: colors.text,
  },
  primary: {
    box: {
      backgroundColor: colors.primary,
      boxShadow: '0 6px 16px rgba(0, 64, 132, 0.24)',
    },
    text: '#FFFFFF',
  },
  soft: { box: { backgroundColor: colors.primarySoft }, text: colors.primary },
  white: {
    box: { backgroundColor: '#FFFFFF', boxShadow: '0 6px 16px rgba(0, 0, 0, 0.16)' },
    text: colors.primary,
  },
};

export function Button({
  busy,
  disabled,
  icon,
  label,
  onPress,
  size = 'large',
  variant = 'primary',
}: {
  busy?: boolean;
  disabled?: boolean;
  icon?: IconName;
  label: string;
  onPress: () => void;
  size?: 'large' | 'medium';
  variant?: Variant;
}) {
  const look = buttonLooks[variant];

  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ busy, disabled: disabled || busy }}
      disabled={disabled || busy}
      onPress={onPress}
      style={({ pressed }) => [
        styles.button,
        { minHeight: size === 'large' ? 56 : 48 },
        look.box,
        disabled && { boxShadow: 'none', opacity: 0.45 },
        pressed && { opacity: 0.88, transform: [{ scale: 0.985 }] },
      ]}
    >
      {busy ? (
        <ActivityIndicator color={look.text} />
      ) : icon ? (
        <Icon color={look.text} name={icon} size={20} />
      ) : null}
      <Text style={[styles.buttonText, { color: look.text, fontSize: size === 'large' ? 17 : 15 }]}>
        {label}
      </Text>
    </Pressable>
  );
}

/**
 * A screen: safe-area padding and the page colour. The home screen leads with the Max logo and a
 * large title; the others with a back arrow and the title beside it.
 */
export function Screen({
  back,
  children,
  right,
  subtitle,
  title,
}: {
  back?: boolean;
  children: ReactNode;
  right?: ReactNode;
  subtitle?: string | null;
  title: string;
}) {
  return (
    <SafeAreaView edges={['top', 'left', 'right']} style={styles.screen}>
      {back ? (
        <View style={styles.bar}>
          <Pressable
            accessibilityLabel="Back to my deliveries"
            accessibilityRole="button"
            hitSlop={8}
            onPress={() => (router.canGoBack() ? router.back() : router.replace('/'))}
            style={({ pressed }) => [styles.back, pressed && { opacity: 0.7 }]}
          >
            <Icon name="chevron-back" size={22} />
          </Pressable>
          <View style={{ flex: 1 }}>
            <Text accessibilityRole="header" numberOfLines={1} style={styles.barTitle}>
              {title}
            </Text>
            {subtitle ? (
              <Text numberOfLines={1} style={styles.subtitle}>
                {subtitle}
              </Text>
            ) : null}
          </View>
          {right}
        </View>
      ) : (
        <View style={styles.top}>
          <View style={styles.brand}>
            <MaxLogo height={30} />
            <View style={styles.brandRule} />
            <Text style={styles.brandName}>{'F&B Deliveries'}</Text>
            {right ? <View style={{ marginLeft: 'auto' }}>{right}</View> : null}
          </View>
          <View style={{ gap: 2 }}>
            <Text accessibilityRole="header" numberOfLines={1} style={styles.title}>
              {title}
            </Text>
            {subtitle ? (
              <Text numberOfLines={1} style={styles.subtitle}>
                {subtitle}
              </Text>
            ) : null}
          </View>
        </View>
      )}
      {children}
    </SafeAreaView>
  );
}

export function Pill({
  children,
  tone,
}: {
  children: ReactNode;
  tone: 'ok' | 'pending' | 'primary';
}) {
  const look = {
    ok: [colors.okSoft, colors.ok],
    pending: [colors.pendingSoft, colors.pending],
    primary: [colors.primarySoft, colors.link],
  }[tone];

  return (
    <View style={[styles.pill, { backgroundColor: look[0] }]}>
      {typeof children === 'string' ? (
        <Text style={[styles.pillText, { color: look[1] }]}>{children}</Text>
      ) : (
        children
      )}
    </View>
  );
}

/**
 * A 6-digit code as six boxes. One real field lies over them (it takes the taps, the keyboard,
 * the texted code's autofill and paste); the boxes only show what is in it.
 */
export function CodeInput({
  autoFocus,
  labelledBy,
  onChange,
  value,
}: {
  autoFocus?: boolean;
  /** The nativeID of the label above it. */
  labelledBy: string;
  onChange: (code: string) => void;
  value: string;
}) {
  const [focused, setFocused] = useState(Boolean(autoFocus));

  return (
    <View>
      <View style={styles.codeBoxes}>
        {Array.from({ length: 6 }, (_, index) => (
          <View
            key={index}
            style={[
              styles.codeBox,
              value[index] ? styles.codeBoxFilled : null,
              focused && index === Math.min(value.length, 5) ? styles.codeBoxOn : null,
            ]}
          >
            <Text style={styles.codeDigit}>{value[index] ?? ''}</Text>
          </View>
        ))}
      </View>
      <TextInput
        accessibilityLabelledBy={labelledBy}
        autoComplete="one-time-code"
        autoFocus={autoFocus}
        caretHidden
        inputMode="numeric"
        maxLength={6}
        onBlur={() => setFocused(false)}
        onChangeText={(text) => onChange(text.replace(/\D/g, ''))}
        onFocus={() => setFocused(true)}
        style={styles.codeField}
        textContentType="oneTimeCode"
        value={value}
      />
    </View>
  );
}

export const styles = StyleSheet.create({
  back: {
    alignItems: 'center',
    backgroundColor: colors.page,
    borderRadius: 999,
    height: 40,
    justifyContent: 'center',
    width: 40,
  },
  bar: {
    alignItems: 'center',
    backgroundColor: colors.surface,
    borderBottomColor: colors.border,
    borderBottomWidth: StyleSheet.hairlineWidth,
    flexDirection: 'row',
    gap: 12,
    paddingHorizontal: 16,
    paddingVertical: 10,
  },
  barTitle: { color: colors.text, fontSize: 18, fontWeight: '700', letterSpacing: -0.2 },
  brand: { alignItems: 'center', flexDirection: 'row', gap: 10 },
  brandName: { color: colors.muted, fontSize: 13, fontWeight: '600', letterSpacing: 0.2 },
  brandRule: { backgroundColor: colors.border, height: 22, width: 1 },
  button: {
    alignItems: 'center',
    borderRadius: 16,
    flexDirection: 'row',
    gap: 8,
    justifyContent: 'center',
    paddingHorizontal: 18,
  },
  buttonText: { fontWeight: '700', letterSpacing: 0.1 },
  card: {
    backgroundColor: colors.surface,
    borderRadius: 22,
    gap: 12,
    padding: 18,
    ...shadow.card,
  },
  codeBox: {
    alignItems: 'center',
    backgroundColor: colors.page,
    borderColor: colors.border,
    borderRadius: 14,
    borderWidth: 1.5,
    flex: 1,
    height: 58,
    justifyContent: 'center',
  },
  codeBoxFilled: { backgroundColor: colors.surface, borderColor: colors.primaryBorder },
  codeBoxOn: { backgroundColor: colors.surface, borderColor: colors.primary },
  codeBoxes: { flexDirection: 'row', gap: 8 },
  codeDigit: { color: colors.text, fontSize: 24, fontWeight: '700' },
  // Over the boxes, unseen: it still takes taps and the keyboard.
  codeField: { ...StyleSheet.absoluteFill, color: 'transparent', opacity: 0 },
  logoTile: {
    alignSelf: 'flex-start',
    backgroundColor: '#FFFFFF',
    borderRadius: 14,
    paddingHorizontal: 12,
    paddingVertical: 8,
  },
  muted: { color: colors.muted, fontSize: 14, lineHeight: 20 },
  pill: {
    alignItems: 'center',
    alignSelf: 'flex-start',
    borderRadius: 999,
    flexDirection: 'row',
    gap: 6,
    paddingHorizontal: 11,
    paddingVertical: 6,
  },
  pillText: { fontSize: 13, fontWeight: '700' },
  screen: { backgroundColor: colors.page, flex: 1 },
  subtitle: { color: colors.muted, fontSize: 14 },
  tile: { alignItems: 'center', justifyContent: 'center' },
  title: { color: colors.text, fontSize: 28, fontWeight: '800', letterSpacing: -0.6 },
  top: {
    backgroundColor: colors.surface,
    borderBottomColor: colors.border,
    borderBottomWidth: StyleSheet.hairlineWidth,
    gap: 16,
    paddingBottom: 16,
    paddingHorizontal: 18,
    paddingTop: 10,
  },
});
