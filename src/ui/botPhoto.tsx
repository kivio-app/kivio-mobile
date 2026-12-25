import { memo } from 'react'
import { Image, StyleSheet, type ViewProps } from 'react-native'
import { Directory, File, Paths } from 'expo-file-system'
import { requireNativeViewManager } from 'expo-modules-core'
import { phone } from '../../modules/kivio-agent'
import { portraitId } from '../core/botArt'

const Photo = phone ? requireNativeViewManager<ViewProps & {portrait:string;play:number}>('KivioAgent','PhoneBotPhoto') : null
function folder(){return new Directory(Paths.document,'kivio-bot-portraits')}

export const BotPhoto=memo(function BotPhoto({id,size,shown,play,replay}:{
  id:string; size:number; shown:boolean; play:boolean; replay:number
}){
  if(!shown || !portraitId.test(id))return null
  const style=[StyleSheet.absoluteFill,{width:size,height:size,borderRadius:size/2}]
  if(Photo)return <Photo pointerEvents="none" style={style} portrait={id} play={play ? replay+1:0}/>
  if(!play && id.endsWith('.gif'))return null
  return <Image pointerEvents="none" style={style} source={{uri:new File(folder(),id).uri}} resizeMode="cover"/>
})
