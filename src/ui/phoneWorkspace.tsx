import { corners, innerCorner } from './corners'
import { MotionPress as Pressable } from './phoneMotion'
import { View, Text, ScrollView } from 'react-native'
import { Check } from 'lucide-react-native'
import { Group, Item, row, useColors } from './phoneKit'
import { useKit } from './kit'
import { desktopPalette, themes, skinName } from './desktopPalette'

export function ThemeGallery() {
  const { settings, change, dark,t:tr } = useKit()
  const c = useColors()
  return (
    <ScrollView contentContainerStyle={{ paddingHorizontal: 16, paddingBottom: 32 }}>
      <Group title={tr("外观","Appearance")}>
        {(['system', 'light', 'dark'] as const).map((t) => (
          <Item
            key={t}
            title={{ light: tr("浅色","Light"), dark: tr("深色","Dark"), system: tr("跟随系统","System") }[t]}
            selected={settings.theme === t}
            onPress={() => change({ theme: t })}
          />
        ))}
      </Group>
      <Text style={{ color: c.sub, fontSize: 12, marginBottom: 9 }}>{tr("主题","Themes")}</Text>
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'space-between', rowGap: 13 }}>
        {themes.map((t) => {
          const p = { ...(dark ? t.dark : t.light), accent: desktopPalette(dark, t.id).accent }
          const active = (settings.skin ?? 'neutral') === t.id
          return (
            <Pressable
              key={t.id}
              accessibilityRole="radio"
              accessibilityState={{ checked: active }}
              accessibilityLabel={skinName(t.id,tr)}
              onPress={() => change({ skin: t.id })}
              style={{
                width: '48%',
                padding: 5,
                borderWidth: active ? 1.5 : 1,
                borderRadius: corners.field,
                borderColor: active ? c.blue : c.line,
                backgroundColor: c.paper,
              }}
            >
              <View
                style={{
                  borderWidth: 0.5,
                  borderColor: p.border,
                  backgroundColor: p.surface,
                  borderRadius: innerCorner(corners.field, 6),
                  overflow: 'hidden',
                  height: 83,
                  flexDirection: 'row',
                }}
              >
                <View
                  style={{
                    width: '26%',
                    backgroundColor: p.surfaceSoft,
                    padding: 5,
                    gap: 6,
                    borderRightWidth: 0.7,
                    borderColor: p.border,
                  }}
                >
                  <View style={{ height: 5, width: 10, borderRadius: corners.pill, backgroundColor: p.accent }} />
                  {[0, 1, 2, 3].map((i) => (
                    <View
                      key={i}
                      style={{
                        height: 6,
                        borderRadius: corners.pill,
                        backgroundColor: i === 1 ? p.surfaceActive : p.border,
                      }}
                    />
                  ))}
                </View>
                <View style={{ flex: 1, padding: 8, gap: 6 }}>
                  <View
                    style={{
                      backgroundColor: p.surfaceHover,
                      width: '65%',
                      height: 12,
                      alignSelf: 'flex-end',
                      borderRadius: corners.pill,
                    }}
                  />
                  <View style={{ backgroundColor: p.text, width: '63%', height: 3, borderRadius: corners.pill }} />
                  <View style={{ backgroundColor: p.textMuted, width: '87%', height: 3, borderRadius: corners.pill }} />
                  <View
                    style={{
                      marginTop: 'auto',
                      borderWidth: 1,
                      borderColor: p.border,
                      borderRadius: corners.pill,
                      height: 18,
                      justifyContent: 'center',
                      padding: 3,
                    }}
                  >
                    <View
                      style={{
                        width: 9,
                        height: 9,
                        backgroundColor: p.accent,
                        borderRadius: corners.pill,
                        alignSelf: 'flex-end',
                      }}
                    />
                  </View>
                </View>
              </View>
              <View
                style={[row, { paddingHorizontal: 5, paddingVertical: 7, justifyContent: 'space-between' }]}
              >
                <Text style={{ fontSize: 13, color: c.text }}>{skinName(t.id,tr)}</Text>
                {active && <Check size={16} color={c.blue} />}
              </View>
            </Pressable>
          )
        })}
      </View>
    </ScrollView>
  )
}
