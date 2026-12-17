import React,{useRef,useState} from 'react';
import {ActivityIndicator,Alert,ActionSheetIOS,Image,Modal,Platform,Pressable,ScrollView,StyleSheet,Text,TextInput,View,useWindowDimensions} from 'react-native';
import {SafeAreaProvider,SafeAreaView} from 'react-native-safe-area-context';
import {StatusBar} from 'expo-status-bar';
import Constants from 'expo-constants';
import {WebView} from 'react-native-webview';
import Slider from '@react-native-community/slider';
import {Ionicons} from '@expo/vector-icons';
import * as Haptics from 'expo-haptics';
import * as Picker from 'expo-image-picker';
import * as Images from 'expo-image-manipulator';
import * as Files from 'expo-file-system/legacy';
import * as Sharing from 'expo-sharing';
const accent='#007AFF',ink='#000000';
const finishes=[['original','Original','original'],['oak','Natural oak','wood'],['marble','Ivory marble','stone'],['checker','Heritage check','stone']];
const defaults={compare:100,scale:100,angle:0,depth:60,shade:55,brush:25,cropZoom:1,cropX:50,cropY:50};
function Tap({icon,label,onPress,selected,disabled,compact=false}){
 return <Pressable accessibilityRole="button" accessibilityLabel={label} accessibilityState={{selected:!!selected,disabled:!!disabled}} disabled={disabled} onPress={()=>{Haptics.selectionAsync().catch(()=>{});onPress();}} style={({pressed})=>[s.tap,compact&&s.iconTap,selected&&s.selected,disabled&&{opacity:.35},pressed&&{opacity:.7,transform:[{scale:.97}]}]}><Ionicons name={icon} size={compact?23:20} color={selected?accent:ink}/>{!compact&&<Text style={[s.tapText,selected&&{color:accent}]}>{label}</Text>}</Pressable>;
}
function Studio(){
 const {height}=useWindowDimensions();
 const [host,setHost]=useState(Constants.expoConfig?.hostUri?.split(':')[0]||''),[connection,setConnection]=useState(null),[error,setError]=useState(''),[connecting,setConnecting]=useState(false);
 const [state,setState]=useState({hasRoom:false,busy:false,current:'oak',name:'Natural oak',mode:'',status:'',canUndo:false,crop:''});
 const [tab,setTab]=useState('Styles'),[surface,setSurface]=useState('floor'),[filter,setFilter]=useState('all'),[full,setFull]=useState(false),[crop,setCrop]=useState(false),[values,setValues]=useState(defaults),[ready,setReady]=useState(false);
 const web=useRef(null),nativeBusy=useRef(false);
 const command=(command,id,value)=>ready&&web.current?.injectJavaScript(`window.dispatchEvent(new CustomEvent('floor-command',{detail:${JSON.stringify({command,id,value})}}));true;`);
 function control(id,value){setValues(v=>({...v,[id]:value}));command('control',id,value);}
 async function connect(){
  const ip=host.trim();
  if(!/^(10\.\d+\.\d+\.\d+|192\.168\.\d+\.\d+|172\.(1[6-9]|2\d|3[01])\.\d+\.\d+)$/.test(ip)||ip.split('.').some(n=>+n>255)){setError('Enter your laptop’s Wi-Fi address.');return;}
  setConnecting(true);setError('');const url=`http://${ip}:4175`;
  try{const controller=new AbortController(),timer=setTimeout(()=>controller.abort(),10000);let response;
   try{response=await fetch(url+'/api/floor-health',{signal:controller.signal});}finally{clearTimeout(timer);}
   const data = await response.json();
   if(!response.ok||(data.model!=='OneFormer' && data.model!=='SAM2+DepthAnythingV2'))throw Error('Start the floor detector on your laptop first.');
   setState({hasRoom:false,busy:false,current:'oak',name:'Natural oak',mode:'',status:'',canUndo:false,crop:''});setValues(defaults);setReady(false);setFull(false);setConnection({url});
  }catch(e){setError(e.name==='AbortError'?'Cannot reach your laptop. Check Wi-Fi and Expo Go local-network access.':e.message);}finally{setConnecting(false);}
 }
 async function showPhotoPicker(){
  if(Platform.OS==='ios'){
   ActionSheetIOS.showActionSheetWithOptions({
    options:['Cancel','Photo Library','Camera'],
    cancelButtonIndex:0
   },
   (buttonIndex)=>{
    if(buttonIndex===1)pick('room',false);
    else if(buttonIndex===2)pick('room',true);
   });
  }else{
   Alert.alert('Change photo','',[{text:'Photo Library',onPress:()=>pick('room',false)},{text:'Camera',onPress:()=>pick('room',true)},{text:'Cancel',style:'cancel'}]);
  }
 }
 async function pick(target='room',camera=false){
  if(nativeBusy.current)return;nativeBusy.current=true;
  try{
   if(camera&&!(await Picker.requestCameraPermissionsAsync()).granted){Alert.alert('Camera access','Allow camera access in Settings, or choose a photo.');return;}
   const opts={mediaTypes:['images'],quality:1,allowsEditing:false};
   const result=camera?await Picker.launchCameraAsync(opts):await Picker.launchImageLibraryAsync(opts);if(result.canceled)return;
   const asset=result.assets[0],limit=target==='material'?1600:1400;
   const resize=asset.width>asset.height?{width:Math.min(limit,asset.width)}:{height:Math.min(limit,asset.height)};
   const image=await Images.manipulateAsync(asset.uri,[{resize}],{compress:.92,format:Images.SaveFormat.JPEG,base64:true});
   if(target==='material'){setValues(v=>({...v,cropZoom:1,cropX:50,cropY:50}));setState(v=>({...v,crop:''}));}
   web.current?.injectJavaScript(`window.dispatchEvent(new CustomEvent('floor-native-photo',{detail:${JSON.stringify({target,src:'data:image/jpeg;base64,'+image.base64})}}));true;`);
  }catch(e){Alert.alert('Could not open photo',e.message);}finally{nativeBusy.current=false;}
 }
 async function onMessage(event){
  if(!connection||!event.nativeEvent.url?.startsWith(connection.url+'/'))return;
  try{
   const message=JSON.parse(event.nativeEvent.data);
   if(message.type==='state'){setState(message);setReady(true);return;}
   if(message.type==='photo-ready'){setState(v=>({...v,crop:message.crop}));setCrop(true);return;}
   if(message.type==='photo-error'){Alert.alert('Could not load photo',message.message);return;}
   if(message.type==='expand'){setFull(true);return;}
   if(message.type==='share'&&!nativeBusy.current&&typeof message.image==='string'&&message.image.startsWith('data:image/png;base64,')&&message.image.length<12000000){
    nativeBusy.current=true;if(!await Sharing.isAvailableAsync())throw Error('Sharing is unavailable on this device.');
    const file=Files.cacheDirectory+'floor-studio-preview.png';
    try{await Files.writeAsStringAsync(file,message.image.slice(22),{encoding:Files.EncodingType.Base64});await Sharing.shareAsync(file,{mimeType:'image/png',UTI:'public.png'});}finally{await Files.deleteAsync(file,{idempotent:true});nativeBusy.current=false;}
   }
  }catch(e){nativeBusy.current=false;Alert.alert('Floor Studio',e.message);}
 }
 const slider=(id,label,min,max,step=1)=><View key={id} style={s.sliderRow}><View style={s.row}><Text style={s.label}>{label}</Text><Text style={s.value}>{Math.round(values[id]*100)/100}{id==='angle'?'°':''}</Text></View><Slider accessibilityLabel={label} style={s.slider} minimumValue={min} maximumValue={max} step={step} value={values[id]} minimumTrackTintColor={accent} maximumTrackTintColor="#E4E0F0" thumbTintColor={accent} onValueChange={v=>control(id,v)}/></View>;
 return <SafeAreaView style={s.safe}><StatusBar style="dark"/>{!connection?<View style={s.setup}>
  <View style={s.logo}><Ionicons name="layers" size={32} color={accent}/></View><Text style={s.brand}>floorstudio<Text style={{color:accent}}> ✦</Text></Text><Text style={s.title}>{'Your room.\nA whole new feeling.'}</Text><Text style={s.body}>Connect to your laptop to start exploring. Keep both devices on the same Wi-Fi.</Text>
  <Text style={s.label}>Laptop Wi-Fi address</Text><TextInput style={s.input} value={host} onChangeText={setHost} autoCapitalize="none" autoCorrect={false} keyboardType="decimal-pad" accessibilityLabel="Laptop Wi-Fi address"/>
  {!!error&&<Text style={s.error}>{error}</Text>}<Pressable style={s.primary} accessibilityRole="button" disabled={connecting} onPress={connect}>{connecting?<ActivityIndicator color="white"/>:<Text style={s.primaryText}>Let’s make it yours →</Text>}</Pressable>
  <Text style={s.hint}>Photos are processed on your laptop without being saved by the detector.</Text>
 </View>:<>
  <View style={s.header}>{full?<Tap icon="chevron-down" label="Done" onPress={()=>setFull(false)}/>:<><View><Text style={s.brand}>floorstudio<Text style={{color:accent}}> ✦</Text></Text><Text style={s.kicker}>A LITTLE CHANGE. A NEW FEELING.</Text></View><Tap compact icon="power-outline" label="Disconnect" onPress={()=>Alert.alert('Disconnect?','Your current preview will close.',[{text:'Keep editing',style:'cancel'},{text:'Disconnect',onPress:()=>setConnection(null)}])}/></>}
   <Tap compact icon="share-outline" label="Share preview" disabled={!state.hasRoom||state.busy} onPress={()=>command('action','save')}/>
  </View>
  <View style={[s.preview,full?{flex:1}:{height:Math.max(210,Math.min(height*.39,400))}]}>
   <WebView ref={web} source={{uri:connection.url+'/?native=1'}} style={s.web} originWhitelist={[connection.url]} javaScriptEnabled scrollEnabled={false} bounces={false} onMessage={onMessage} onShouldStartLoadWithRequest={r=>r.url.startsWith(connection.url+'/')||r.url==='about:blank'} onError={()=>{setConnection(null);setError('Connection lost. Keep your laptop awake and reconnect.');}} onHttpError={e=>{if(e.nativeEvent.statusCode>=400){setConnection(null);setError('The laptop server could not load the preview. Reconnect to try again.');}}} onContentProcessDidTerminate={()=>{setConnection(null);setError('The preview closed. Reconnect and choose your photo again.');}}/>
   {!state.hasRoom&&<View style={s.empty}><Image source={{uri:connection.url+'/assets/room.jpg'}} style={StyleSheet.absoluteFillObject}/><View style={s.scrim}/><View style={s.emptyContent}><Text style={s.emptyTitle}>{'Meet your\nnext floor.'}</Text><Text style={s.emptyText}>Start with a photo of your space.</Text><Pressable disabled={!ready} onPress={()=>pick()} style={s.lime}><Ionicons name="add" size={23} color={ink}/><Text style={s.limeText}>Add your room</Text></Pressable><Pressable disabled={!ready} onPress={()=>command('action','demo')} style={s.demo}><Text style={s.emptyText}>Try a sample room ↗</Text></Pressable></View></View>}
   {state.hasRoom&&<><View style={s.previewTop}><View style={s.badge}><Text style={s.badgeText}>{state.name}</Text></View><Tap compact icon={full?'contract-outline':'expand-outline'} label={full?'Close full screen':'Full screen'} onPress={()=>setFull(v=>!v)}/></View>{state.busy&&<View style={s.processing}><ActivityIndicator color={accent}/><Text style={s.label}>Finding every edge…</Text></View>}</>}
  </View>
  <View style={s.compare}><Text style={s.compareLabel}>Before</Text><Slider accessibilityLabel="Before and after comparison" disabled={!state.hasRoom} style={{flex:1,height:38}} minimumValue={0} maximumValue={100} value={values.compare} minimumTrackTintColor={accent} maximumTrackTintColor="#E4E0F0" thumbTintColor={accent} onValueChange={v=>control('compare',v)}/><Text style={s.compareLabel}>After</Text></View>
  {full&&state.mode&&<View style={s.photoActions}>{state.mode==='outline'&&<Tap icon="checkmark" label="Apply boundary" onPress={()=>command('action','finish')}/>}<Tap icon="close" label="Finish editing" onPress={()=>command('action','cancel')}/></View>}
  <View style={[s.editor,full&&{display:'none'}]}>
   <View style={s.photoActions}><Tap icon="image-outline" label={state.hasRoom?'Change photo':'Choose photo'} disabled={!ready||state.busy} onPress={showPhotoPicker}/></View>
   <Text accessibilityLiveRegion="polite" numberOfLines={2} style={s.status}>{error||state.status||'Choose a room and explore the collection.'}</Text>
   <ScrollView style={{flex:1}} contentContainerStyle={{paddingBottom:14}} showsVerticalScrollIndicator={false}>
    {tab==='Styles'?<><View style={s.sectionHeading}><Text style={s.sectionTitle}>Surface Style</Text><Tap compact icon="add-circle-outline" label="Upload texture" disabled={!ready} onPress={()=>pick('material')}/></View><View style={s.filters}>{[['floor','Floor'],['wall','Walls'],['carpet','Carpets']].map(([id,label])=><Pressable key={id} accessibilityRole="button" accessibilityState={{selected:surface===id}} onPress={()=>{setSurface(id);command('surface',id);Haptics.selectionAsync().catch(()=>{});}} style={[s.filter,surface===id&&s.filterActive]}><Text style={[s.filterText,surface===id&&{color:'white'}]}>{label}</Text></Pressable>)}</View>
     <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={s.cards}>{surface==='floor'?finishes.map(([id,name])=><Pressable key={id} accessibilityRole="button" accessibilityState={{selected:state.current===id}} disabled={!ready} onPress={()=>{Haptics.selectionAsync().catch(()=>{});command('material',id);}} style={[s.card,state.current===id&&s.cardSelected]}>{id==='original'?<View style={[s.swatch,{backgroundColor:'#E5E5EA',justifyContent:'center',alignItems:'center'}]}><Ionicons name="close" size={32} color="#8E8E93"/></View>:<Image source={{uri:connection.url+'/assets/native-'+id+'.jpg'}} style={s.swatch}/>}{state.current===id&&<View style={s.check}><Ionicons name="checkmark" size={14} color="white"/></View>}<Text style={s.cardName}>{name}</Text></Pressable>):surface==='wall'?[['original','Original'],['paint_white','Pure White'],['paint_sage','Sage Green'],['paint_yellow','Sunny Yellow']].map(([id,name])=><Pressable key={id} accessibilityRole="button" accessibilityState={{selected:state.wall===id}} disabled={!ready} onPress={()=>{Haptics.selectionAsync().catch(()=>{});command('wall',id);}} style={[s.card,state.wall===id&&s.cardSelected]}><View style={[s.swatch, {backgroundColor: id==='original'?'#E5E5EA':id==='paint_white'?'#F5F5F0':id==='paint_sage'?'#A8B5A1':id==='paint_yellow'?'#FFE066':'#FFE066', justifyContent:'center', alignItems:'center'}]}>{id==='original'&&<Ionicons name="close" size={32} color="#8E8E93"/>}</View>{state.wall===id&&<View style={s.check}><Ionicons name="checkmark" size={14} color="white"/></View>}<Text style={s.cardName}>{name}</Text></Pressable>):[['original','Original'],['carpet_beige','Soft Beige'],['carpet_pattern','Persian Pattern'],['carpet_gray','Charcoal Wool']].map(([id,name])=><Pressable key={id} accessibilityRole="button" accessibilityState={{selected:state.current===id}} disabled={!ready} onPress={()=>{Haptics.selectionAsync().catch(()=>{});command('material',id);}} style={[s.card,state.current===id&&s.cardSelected]}>{id==='original'?<View style={[s.swatch,{backgroundColor:'#E5E5EA',justifyContent:'center',alignItems:'center'}]}><Ionicons name="close" size={32} color="#8E8E93"/></View>:<Image source={{uri:connection.url+'/assets/native-'+id+'.jpg'}} style={s.swatch}/>}{state.current===id&&<View style={s.check}><Ionicons name="checkmark" size={14} color="white"/></View>}<Text style={s.cardName}>{name}</Text></Pressable>)}</ScrollView>
    </>:tab==='Adjust'?<View style={s.adjust}><Text style={s.sectionTitle}>Make it yours</Text>{slider('scale','Pattern size',40,220)}{slider('angle','Direction',0,180,5)}{slider('depth','Perspective',0,95)}{slider('shade','Room shading',0,100)}</View>:<View style={s.adjust}><Text style={s.sectionTitle}>Finishing touches</Text><Text style={s.hint}>Draw on the photo to refine its edges.</Text><View style={s.toolRow}>{[['add','Add','brush-outline'],['erase','Erase','remove-circle-outline'],['outline','Outline','scan-outline']].map(([id,label,icon])=><Tap key={id} icon={icon} label={label} selected={state.mode===id} disabled={!state.hasRoom||state.busy} onPress={()=>command('tool',id)}/>)}</View>{state.mode==='outline'?<View style={s.toolRow}><Tap icon="checkmark" label="Apply boundary" onPress={()=>command('action','finish')}/><Tap icon="close" label="Cancel" onPress={()=>command('action','cancel')}/></View>:slider('brush','Brush size',5,90)}<View style={s.toolRow}><Tap icon="arrow-undo-outline" label="Undo" disabled={!state.canUndo||state.busy} onPress={()=>command('action','undo')}/><Tap icon="sparkles-outline" label="Detect again" disabled={!state.hasRoom||state.busy} onPress={()=>command('action','detect')}/></View></View>}
   </ScrollView>
   <View style={s.dock}>{[['Styles','color-palette-outline','color-palette'],['Adjust','options-outline','options'],['Touch up','brush-outline','brush']].map(([name,icon,iconSelected])=><Pressable key={name} accessibilityRole="tab" accessibilityState={{selected:tab===name}} onPress={()=>{setTab(name);command('tool','');Haptics.selectionAsync().catch(()=>{});}} style={s.dockItem}><View style={s.dockIcon}><Ionicons name={tab===name?iconSelected:icon} size={24} color={tab===name?accent:'#8E8E93'}/></View><Text style={[s.dockText,tab===name&&{color:accent}]}>{name}</Text></Pressable>)}</View>
  </View>
  <Modal visible={crop} animationType="slide" presentationStyle="pageSheet" onRequestClose={()=>setCrop(false)}><SafeAreaView style={s.cropSheet}><View style={s.row}><Text style={s.sectionTitle}>Your material</Text><Tap compact icon="close" label="Cancel crop" onPress={()=>setCrop(false)}/></View><Text style={s.hint}>Crop out edges so the sample repeats cleanly.</Text>{state.crop?<Image source={{uri:state.crop}} style={s.cropImage}/>:<ActivityIndicator style={s.cropImage} color={accent}/>}<ScrollView>{slider('cropZoom','Zoom',1,4,.05)}{slider('cropX','Horizontal position',0,100)}{slider('cropY','Vertical position',0,100)}</ScrollView><Pressable style={s.primary} disabled={!state.crop} onPress={()=>{command('action','applyCrop');setCrop(false);}}><Text style={s.primaryText}>Use this material</Text></Pressable></SafeAreaView></Modal>
 </>}</SafeAreaView>;
}
export default function App(){return <SafeAreaProvider><Studio/></SafeAreaProvider>;}
const s=StyleSheet.create({safe:{flex:1,backgroundColor:'#F2F2F7'},setup:{flex:1,padding:28,justifyContent:'center',alignItems:'flex-start'},logo:{backgroundColor:'#E5E5EA',borderRadius:16,width:60,height:60,alignItems:'center',justifyContent:'center',marginBottom:24},brand:{fontSize:28,fontWeight:'700',letterSpacing:-0.5,color:ink},title:{fontSize:34,fontWeight:'700',letterSpacing:-1.0,color:ink,marginTop:16},body:{fontSize:17,lineHeight:22,color:'#3C3C4399',marginVertical:20},label:{fontSize:13,fontWeight:'500',color:'#3C3C4399'},input:{backgroundColor:'white',borderWidth:StyleSheet.hairlineWidth,borderColor:'#C6C6C8',borderRadius:10,padding:16,fontSize:17,marginTop:8,marginBottom:18,width:'100%'},primary:{backgroundColor:accent,padding:16,borderRadius:14,alignItems:'center',width:'100%'},primaryText:{color:'white',fontWeight:'600',fontSize:17},hint:{fontSize:13,color:'#3C3C4399',lineHeight:18,marginVertical:12},error:{color:'#FF3B30',marginBottom:12},header:{height:60,flexDirection:'row',alignItems:'center',justifyContent:'space-between',paddingHorizontal:16,gap:8,backgroundColor:'#F2F2F7'},kicker:{fontSize:10,fontWeight:'600',letterSpacing:1.0,color:'#8E8E93',marginTop:2},tap:{minHeight:44,flexDirection:'row',gap:7,alignItems:'center',justifyContent:'center',paddingHorizontal:14,borderRadius:12,backgroundColor:'#E5E5EA'},iconTap:{width:44,padding:0,backgroundColor:'#E5E5EA'},tapText:{fontSize:15,fontWeight:'500',color:accent},selected:{backgroundColor:'#007AFF22'},preview:{marginHorizontal:16,borderRadius:20,overflow:'hidden',backgroundColor:'#E5E5EA'},web:{flex:1,backgroundColor:'#E5E5EA'},empty:{...StyleSheet.absoluteFillObject},scrim:{...StyleSheet.absoluteFillObject,backgroundColor:'#00000066'},emptyContent:{flex:1,padding:26,justifyContent:'center'},emptyTitle:{fontSize:34,fontWeight:'700',lineHeight:41,letterSpacing:-1.0,color:'white'},emptyText:{fontSize:15,color:'#FFFFFFE8',marginTop:8},lime:{alignSelf:'flex-start',marginTop:18,backgroundColor:accent,paddingHorizontal:16,paddingVertical:12,borderRadius:14,flexDirection:'row',gap:6,alignItems:'center'},limeText:{fontSize:17,fontWeight:'600',color:'white'},demo:{minHeight:40,justifyContent:'center'},previewTop:{position:'absolute',top:12,left:12,right:12,flexDirection:'row',justifyContent:'space-between',alignItems:'center'},badge:{backgroundColor:'#00000099',paddingVertical:6,paddingHorizontal:12,borderRadius:16},badgeText:{color:'white',fontSize:13,fontWeight:'500'},processing:{position:'absolute',bottom:16,alignSelf:'center',flexDirection:'row',alignItems:'center',gap:8,backgroundColor:'#FFFFFFEE',borderRadius:20,padding:12},compare:{flexDirection:'row',alignItems:'center',gap:10,paddingHorizontal:24,paddingTop:10,paddingBottom:10},compareLabel:{fontSize:13,color:'#8E8E93',fontWeight:'500'},editor:{flex:1},photoActions:{flexDirection:'row',justifyContent:'center',gap:9,marginTop:8},status:{fontSize:13,lineHeight:18,color:'#8E8E93',paddingHorizontal:24,marginVertical:12,minHeight:36},sectionHeading:{paddingHorizontal:24,flexDirection:'row',alignItems:'center',justifyContent:'space-between'},sectionTitle:{fontSize:22,fontWeight:'700',letterSpacing:-.5,color:ink},filters:{flexDirection:'row',paddingHorizontal:24,gap:8,marginTop:12,marginBottom:16},filter:{paddingHorizontal:14,paddingVertical:8,borderRadius:16,backgroundColor:'#E5E5EA'},filterActive:{backgroundColor:ink},filterText:{fontSize:14,fontWeight:'500',color:'#3C3C43'},cards:{paddingHorizontal:24,gap:12},card:{width:120,padding:4,borderRadius:16,backgroundColor:'white',borderWidth:2,borderColor:'transparent',shadowColor:'#000',shadowOpacity:0.05,shadowRadius:8,shadowOffset:{width:0,height:2}},cardSelected:{borderColor:accent},swatch:{height:80,width:'100%',borderRadius:10},cardName:{fontSize:13,fontWeight:'500',marginTop:8,marginBottom:6,marginHorizontal:4,color:ink},check:{position:'absolute',right:8,top:8,width:22,height:22,borderRadius:11,backgroundColor:accent,justifyContent:'center',alignItems:'center'},adjust:{paddingHorizontal:24},sliderRow:{marginTop:16},row:{flexDirection:'row',justifyContent:'space-between',alignItems:'center'},value:{fontSize:15,color:accent,fontWeight:'500'},slider:{height:40,marginHorizontal:-8},toolRow:{flexDirection:'row',gap:8,marginVertical:10,flexWrap:'wrap'},dock:{flexDirection:'row',backgroundColor:'#F8F8F8',paddingTop:8,paddingBottom:20,borderTopWidth:StyleSheet.hairlineWidth,borderColor:'#C6C6C8'},dockItem:{flex:1,alignItems:'center',minHeight:50},dockIcon:{height:30,alignItems:'center',justifyContent:'center'},dockText:{fontSize:10,fontWeight:'500',color:'#8E8E93'},cropSheet:{flex:1,padding:24,backgroundColor:'#F2F2F7'},cropImage:{width:240,height:240,alignSelf:'center',borderRadius:20,marginVertical:16}});











