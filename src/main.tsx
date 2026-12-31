import React from 'react'
import ReactDOM from 'react-dom/client'
import './styles/tokens.css'
import './index.css'
import './styles/joy.css'
import App from './App'
import { placeUnsentSource } from './lib/unsentSource'

placeUnsentSource()

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
)
