import CreateRoomScreen from './CreateRoomScreen'
import GitHubCallbackScreen from './GitHubCallbackScreen'
import RoomPage from './RoomPage'

function App() {
  const path = window.location.pathname
  if (path === '/') {
    return <CreateRoomScreen />
  }
  if (path === '/auth/github/callback') {
    return <GitHubCallbackScreen />
  }
  // Every other path goes to RoomPage, which handles room links and shows
  // its own message for invalid ones.
  return <RoomPage />
}

export default App
